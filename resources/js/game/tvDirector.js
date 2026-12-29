/**
 * ТВ режисура на реплея/attract демото: крайпътни постове НАПРЕД по
 * трасето, дълъг обектив с автозуум, операторска пружина с whip при
 * преминаване, хели и нисък кадър в ротация, parc fermé в края.
 *
 * Защо: старата логика режеше към НАЙ-БЛИЗКИЯ пост, когато колата се
 * отдалечи на 170 m — т.е. ~12 m приближаване и 158 m задници (обърнато
 * спрямо телевизията). Тук постът се избира 110–170 m ПРЕДИ колата,
 * държи се, докато тя не го отмине с 25 m, и се реже напред. Индексът на
 * колата по трасето идва от реплей драйвера (хинтирана проекция), не от
 * евклидово разстояние.
 *
 * Директорът е собственик на реплей часовника (t в кадри) и кара рига през
 * replayDriver; Game чете director.car за частици/следи/звук/сянка.
 * Чисто презентационно — не пише в симулацията.
 *
 * Car-mounted shots (car wave 5, W5-8): the 'tcam' post of SHOT_CYCLE is
 * placed and held exactly like a trackside 'post'. At the cut the director
 * decides once whether it films from the car (the rig's descriptors carry
 * `cams`, car shots are on, |v| ≥ CAR_SHOT.minSpeed): then the camera rides
 * the anchor through the body's world matrix, rolls with the car and uses its
 * own near plane; otherwise its tower films it where the line of sight let
 * the slot stand like a post, else the heli (step 6: placed blind it pushed
 * the reduced-motion mix to 82% posts, many of them in trees). Car
 * wave 5 review: the pos1 pod (a lens just over a featureless deck) and the
 * rear camera (an empty road: a replay has no car behind) are not used; step
 * 6: nor the nose cameras (60% empty road, a red blob of nose tip, no tyre:
 * their slot is a 'low' shot until an anchor frames the front wing and a
 * front tyre). The contract keeps every anchor.
 *
 * Line of sight (step 6: the 11-slot cycle put more posts where a heli or a
 * low shot had been, in a canopy or behind a facade): a 'post' or 'low' lens
 * must stand in no tree crown or building and see the road it films the car
 * on (SIGHT_ROWS) through none. The slot tries PLACE's candidates in order
 * (its row, then rows PLACE.shifts along the track; a post at each of
 * PLACE.laterals beyond the edge, where camera towers stand on the barrier
 * and catch-fence line; each on the inside, then the outside) and only when
 * all are blocked becomes a heli. With the other side alone the heli took
 * half of a forest lap (Monza, Red Bull Ring: 20–31 % → 49–55 %), a near-
 * vertical strip of road instead of the world feed's long lens. A heli never
 * follows a heli within PLACE.heliGap slots: the cycle's own heli slot is
 * filmed from a post (or low) instead. The obstacles come from
 * `options.obstacles` (the near forest's instances, the OSM buildings mesh.js
 * tags with their rings), indexed once with the posts.
 *
 * A post the hold rules would drop on the next frame (passed by CUT_AFTER, or
 * more than LOST_DISTANCE away) is never chosen: where grandstands or the pit
 * leave a gap of more than LOST_DISTANCE between posts such a pick re-cut
 * every frame for seconds, and on a car post every re-cut alternated its
 * anchor (a full-frame swap at the frame rate). Across such a gap the heli
 * films (GAP_HOLD at least), and a re-pick of the post on screen is no cut.
 *
 * Game turns car shots off under reduced motion and „Без мигащи ефекти"
 * (setCarShots); under „Без мигащи ефекти" (setFlickerSafe, W3a) fixed trackside
 * cameras film (TV_GUARD.toggle 'still': clear posts, no pan, zoom or follow; they
 * only cut, and the car crosses a still frame; 'heli': one continuous heli). Game
 * reads `onCar` for a camera that moves with the car where
 * cameraMode() 'tv' alone would mean a static trackside one: the road's kerb
 * fade, no radial speed blur, the car's tunnel, the sun box.
 *
 * W3a TVD-2 (LD-A22 as amended by LD-A23): `shot.follow` marks a heli on the
 * orbit that rides with the car (TV_GUARD.follow), so Game feeds the car's
 * speed to the road there (#feedSurfaceMotion): with speed 0 the kerb stripes
 * streamed under the heli with no fade fed. The scenery's helicopter does not
 * move with the car and never follows. On the circuits of CAR_SLOT_HELI the
 * desktop car slot films from that heli instead of the car (the car shot whipped
 * trees past). TV_GUARD.strip and .toggle are the Strip's and the toggle's
 * candidate mechanisms (module constants; the closing file keeps the chosen).
 *
 * W3a TVD-3 (LD-A34): TV_GUARD.phone 'heli' (L1) films every slot of the phone
 * path from the heli that follows the car, low slots too (the scan's phone 7–9
 * sat in the low shot); 'pass' (L2) keeps the low shot but ends it with one cut
 * to that heli L2_PASS m before the car reaches the lens (the 7–9 came with the
 * pass: the approach's last metres, the whip and the pan) and opens it only from
 * the pick window, for a second at least, when the ground does not hide the car;
 * 'low' is tvd-7's heli and low shots. TV_GUARD.stillSight
 * is the fixed cameras' line of sight (F6): a camera waiting for a car 160–460 m
 * out had filmed it through crowns, buildings or a hill, so a cut to a fixed
 * camera waits until it sees the car ('row': the director's own rowHidden to the
 * car's road row) or the car is inside its sight-tested reach ('reach'); until
 * then the camera on screen holds and its frame may be empty. TV_GUARD.phoneStill
 * 'ranges' films the phone path (toggle off) from those fixed cameras inside the
 * metre ranges of PHONE_STILL_RANGES, where the following heli streamed red/white
 * kerbs and painted barriers under the car (the measured places only, on Monaco,
 * Baku, Miami, Shanghai and Zandvoort), and only there: the cut into a range and
 * the cut out of it come as the car crosses its edge.
 *
 * W3a TVD-3c (LD-A36): TV_GUARD.stillSight 'drawn' (g1) and 'car' (g2) give the
 * fixed cameras their own line of sight on the circuits of TV_GUARD.stillSightAt
 * (Monaco, Baku: a facade and a roof hid the car from a camera whose reach the
 * director's 0.75 × building model called clear): the OSM buildings at the height
 * mesh.js draws them and Monaco's tunnel gallery count, for whether a post may be a
 * fixed camera, for its reach and for the cut's gate ('car': the camera's line to
 * the car itself must be clear too). TV_GUARD.tunnelStill 'bore' (T1, LD-A36.10):
 * the gallery hid the car from every TV view for 4–7 s, so where the car is inside
 * TV_GUARD.tunnelStillAt's metres the fixed cameras (the toggle and PHONE_STILL)
 * film from cameras inside the bore, on its outer wall, each aimed back up the bore.
 * The shared posts, every other lens and every other circuit are untouched.
 *
 * A chunk of its own (step 7 W2.2): until it loads, Game holds an inert
 * stand-in (not active, not on the car, cutSerial 0, car null, cameraMode()
 * 'tv', start() false), so every per-frame reader works unchanged, and attract
 * and replay wait for the import. Before its first start() a director reads
 * like that stand-in (inactive, off the car, cutSerial 0, 'tv', update() a
 * no-op) and its cutSerial only grows, so the swap is no cut. The module
 * imports nothing the Game chunk does not already hold (three, the drivetrain,
 * the replay driver): the chunk carries the director alone.
 */

import * as THREE from 'three';

import { createDrivetrain, updateDrivetrain } from './drivetrain.js';
import { FRAME_STRIDE, createReplayDriver, createReplayOut } from './replayDriver.js';

/** Постове на всеки ~180 m; цикъл на кадрите; страничен отстъп на високия/ниския пост. */
const POST_SPACING = 180;
export const SHOT_CYCLE = Object.freeze(['post', 'post', 'heli', 'post', 'tcam', 'post', 'low', 'post', 'low', 'post', 'post']);

/**
 * The `cams` anchors each car post type films from, alternating per car shot of that type (W3-final's: LD-A121 R3-1
 * took W4.7 off the automatic path, so the pod films only when setCamera('pod') forces it).
 */
export const CAR_SHOTS = Object.freeze({ tcam: Object.freeze(['tcam']) });

/**
 * Car shots: the near plane on the car (m), the speed a car post needs at the
 * cut to film from the car (m/s) and the clamp of the vertical FOV (degrees).
 * The director reads the module constants; CAR_SHOT carries them for the
 * tests (Game takes only createTvDirector, so the bundle drops the object).
 * CAR_MIN_SPEED was 20: at Monaco the cut after Portier comes at 16 m/s and
 * the one before Rascasse at 14, so towers filmed the tunnel's outside and a
 * house wall there (LD-A131 §2).
 */
const CAR_NEAR = 0.04;
const CAR_MIN_SPEED = 12;
const CAR_FOV_MIN = 30;
const CAR_FOV_MAX = 80;
/**
 * W4.7, the 'pod' anchor on the left sidepod's shoulder, from descriptors.wheels.fl (body frame: +x left, +y up, +z
 * forward): x the hub's × POD[0], y and z the hub's + POD[1] and POD[2] radii; it looks forward and out along
 * POD_DIRECTION at that tyre (the wing's endplate beyond it) with the cams' horizontal 70°. On the shipped car the
 * nearest triangle is 0.20 m from the lens, on the procedural one 0.27 m (CAR_NEAR's near plane reaches 0.055 m).
 */
const POD = [0.734, 1.673, -4.436];
const POD_DIRECTION = [0.13, -0.21, 0.97];
export const CAR_SHOT = Object.freeze({
    near: CAR_NEAR,
    minSpeed: CAR_MIN_SPEED,
    fovMin: CAR_FOV_MIN,
    fovMax: CAR_FOV_MAX,
    pod: Object.freeze({ hub: POD, direction: POD_DIRECTION, fovDeg: 70 }),
});

/**
 * Line of sight (module header): the road rows a post must see the car on
 * (metres along the track from its own row: the approach it films from
 * PICK_MAX out), sampled every SIGHT_STEP m from the lens to SIGHT_END m short
 * of the road's centre (the road and its verge hold no obstacle); a post that
 * sees more than one of them through a crown or a building is blocked. A
 * tree's crown: its geometry's bounds radius, from a quarter of its height to
 * its top. A building: its ring up to 0.75 of the circuit's height (the
 * lowest mesh.js draws). Indexed in SIGHT_CELL m cells.
 *
 * `reach`: a post picked from farther out than PICK_MAX (the fallback across
 * a gap) films the car from there, so its `reach` is the last of these rows
 * it sees clear, in order (PICK_MAX when the first is blocked, LOST_DISTANCE
 * when all are clear), and choosePost passes it over while the car is
 * farther: the next post or the gap heli films until then (Spa 960 m: a post
 * 330 m out filmed the car through the Raidillon forest for 3 s).
 */
export const SIGHT = Object.freeze({
    rows: Object.freeze([0, -40, -90, -150]),
    reach: Object.freeze([-200, -260, -330, -400]),
    step: 2,
    end: 8,
    cell: 10,
});
/**
 * Placement candidates (module header): metres along the track from the
 * slot's row, a post's lateral offsets beyond the road edge (the first is the
 * classic 16 m tower, then the catch-fence and barrier lines), the fewest
 * slots between two helis, and how far a lens keeps from a stand's walls.
 */
export const PLACE = Object.freeze({
    shifts: Object.freeze([0, 20, -20, 40, -40]),
    laterals: Object.freeze([16, 10, 6]),
    heliGap: 3,
    // A lens this close to a stand's wall (m) films the wall (3–6 m from it, half the frame).
    standClear: 8,
});
const POST_HEIGHT = 7;
const LOW_LATERAL = 2.2;
const LOW_HEIGHT = 0.45;

/** Прозорец за избор напред (m) и колко след преминаването се реже. */
const PICK_MIN = 110;
const PICK_MAX = 170;
const PICK_FALLBACK_MIN = 60;
const CUT_AFTER = 25;
/** Сеек/телепорт: колата се е озовала далеч от поста → нов кадър. */
const LOST_DISTANCE = 400;
/** The heli across a gap with no post in reach holds at least this long (s, real time). */
const GAP_HOLD = 2;
/**
 * W4.6: on a street circuit a slot with every candidate blocked tries the nearest roof within ROOF_REACH m, ROOF_UP m up
 * (50: Monaco's Portier slot has its facade 40.1 m from the centreline). A lens stays only where its reads pass:
 * ROOF_OUT's circuits keep the heli (Baku by name: its one roof slot read worse than W3-final in both windows, LD-A116 §3;
 * Monaco by name: its 1080 m roof read worse than W3-final's heli, LD-A118 §2 R2-2).
 */
const ROOF_REACH = 50;
const ROOF_UP = 3;
const ROOF_OUT = Object.freeze(['baku', 'monaco']);
/**
 * W4.4: the slots (metres) placed without the armco, so a low slot keeps W3-final's low post (Jeddah 1080 and 1440 m by
 * name: their armco-only posts read worse than W3-final's low lens, LD-A118 §2 R2-4; Jeddah 3060 m's armco-only post
 * and Suzuka's low moved 1440 → 1460 m likewise, LD-A121 R3-2/R3-3; Monaco 3060 m's low, which the armco moved across
 * the road (read WCAG 7 → 8), and Miami 1080 m's and Shanghai 3060 m's armco-only posts, never read beside W3-final's
 * T-cam, LD-A122 R3-4).
 */
const ARMCO_OUT = Object.freeze({ jeddah: Object.freeze([1080, 1440, 3060]), miami: Object.freeze([1080]), monaco: Object.freeze([3060]), shanghai: Object.freeze([3060]), suzuka: Object.freeze([1440]) });

/**
 * Зуум: 2·atan(FRAME_METERS / d) по късата ос на екрана (~18 m при колата), между 12° и 50°. W3-final's lens on
 * purpose: W4.1's narrower one magnified every flashing element and was dropped by name (LD-A116 §3 FIX-1).
 */
const FRAME_METERS = 9;
const ZOOM_MIN = 12;
const ZOOM_MAX = 50;
const ZOOM_DAMPING = 4;
const HELI_FOV_MIN = 18;
const HELI_FOV_MAX = 30;
const LOW_FOV = 65;
/**
 * The low lens zooms from this (step 6 r2): a 1 m car 163 m out (the pick
 * window's far end) is still 4 px at 540p. Narrower, it magnified the boards
 * and poles on the verge beside the lens into black slabs (12°: across the
 * frame; 30°: a third of it).
 */
const LOW_FOV_MIN = 45;
const PARC_FOV = 40;

/**
 * The operator: a critically damped spring (ω) on the look point, which rides
 * LOOK_LEAD s of the car's travel ahead of it (lead room). Such a spring
 * trails a target moving at v by v·2/ω (SPRING_LAG, 0.33 s): with the lead
 * alone on the target the look point sat 0.18 s BEHIND the car (15 m at
 * 300 km/h), so the car hung at the top edge of the heli and left a near
 * post's frame (step 6 line-of-sight sweep: the car off screen in about half
 * of the heli frames and of the posts within 75 m). The target leads by
 * SPRING_LAG more, and a cut starts the spring at that steady state.
 */
const SPRING_OMEGA = 6;
const LOOK_LEAD = 0.05;
const SPRING_LAG = 2 / SPRING_OMEGA;
/** The spring integrates a frame in steps of at most 1/SPRING_RATE s (MAX_FRAME_TIME 0.1 s → 3). */
const SPRING_RATE = 30;
const SPRING_STEPS = 4;

/**
 * Хели: орбита около колата. The scenery's helicopter films when it is
 * within HELI_REAL_RANGE and may zoom to ZOOM_MIN: at 500 m and 24° the car
 * was 2–3 px tall at 540p (step 6, Red Bull Ring); at 250 m and 12° it is ≥ 10.
 * 0: never. The range is asked at every frame, so with 250 the picture jumped
 * to that helicopter and back inside a shot, without a cut (Suzuka, Interlagos,
 * Monaco, Marina Bay: LD-A131 §2).
 * The orbit looks down 36°, a broadcast helicopter's angle (step 6: 40 m back
 * looked down 54°, a drone's strip of road with no scenery); farther out
 * than that the forest beside the road crossed its sight line. A street
 * circuit keeps the steep orbit: at 36° its facades hid the car in a quarter
 * of the heli frames (Monaco; half at Marina Bay).
 */
const HELI_BACK = 75;
const HELI_BACK_STREET = 40;
const HELI_UP = 55;
const HELI_RATE = 0.15;
const HELI_REAL_RANGE = 0;

/**
 * W3a TVD-2, the guard's candidate switches (one value per lab side):
 * - FOLLOW_ALL: every heli on the following orbit feeds the car's speed to the
 *   road (tvd-6a); false: only under „Без мигащи ефекти" or on a lowPower
 *   device (tvd-6b), so the desktop default heli keeps W2's road.
 * - STRIP_W2 / STRIP_HOLD: Las Vegas on a lowPower device films W2's shot mix
 *   (tvd-6s), or its heli re-cuts after HELI_HOLD s (tvd-6h): the Strip's 2 → 5
 *   sat in one 17 s heli (frames 319–830).
 * - TOGGLE_STILL: „Без мигащи ефекти" films from fixed trackside cameras that
 *   only cut (no pan, zoom or follow; the car crosses a still frame), for the
 *   motion-sensitive as well as the photosensitive (tvd-6c); false: one heli.
 * CAR_SLOT_HELI: the circuits whose desktop car slot films from the following
 * heli (LD-A22.2 as amended: Red Bull Ring and Suzuka, not Spa).
 *
 * W3a TVD-3 (LD-A34), three more:
 * - PHONE_LENS: the phone path's lenses. 'heli' (L1, LD-A34.6): every slot films
 *   from the heli that follows the car, low slots too, so the phone replay is one
 *   continuous heli between seeks; 'pass' (L2): the low shot stays, but it ends
 *   with one cut to the following heli when the car is L2_PASS m before the lens
 *   (that heli films the slot until the car is CUT_AFTER past it, and the next
 *   slot's heli goes on without a cut), and a low slot films with the low lens
 *   only when the car is at least PICK_MIN out (the pick window, never a near
 *   fallback after a seek), the shot lasts MIN_CUT_GAP s or more before its pass
 *   cut, the last cut is that long ago, and the ground (the terrain or a crest of
 *   the road) does not hide the car from the lens; else the heli films the slot;
 *   'low' (tvd-7): the heli and the low shots. Las Vegas keeps W2's mix under
 *   STRIP_W2 either way.
 * - STILL_SIGHT: when a cut to a fixed camera may happen (F6, LD-A34.7 item 2;
 *   wherever fixed cameras film). 'row' (m1): only while the director's own
 *   rowHidden shows the camera's line to the car's current road row clear;
 *   'reach' (m2, TVD-3c's g0): a waiting camera only while the car is inside its
 *   sight-tested reach; 'none' (tvd-7): at once. Until then the camera on screen
 *   holds and its frame may be empty (the car crosses a still frame by design). A
 *   start, seek or switch (nothing on screen) cuts at once. TVD-3c (LD-A36.6 item
 *   2): 'drawn' (g1) is 'reach' with, on STILL_SIGHT_AT's circuits, the fixed
 *   cameras' own sight tests (a post's clear line on SIGHT.rows, its reach, the
 *   gate) on the buildings at their drawn height and the tunnel gallery; 'car' (g2)
 *   is 'drawn' whose gate also needs the camera's line to the car itself clear.
 * - PHONE_STILL: 'ranges' (LD-A34.2 item 2, LD-A34.3, LD-A34.9 item 4): on the
 *   phone path with the toggle off, the fixed cameras film inside the circuit's
 *   PHONE_STILL_RANGES (metres along the lap, [from, to) pairs), as under the
 *   toggle (stillShot, STILL_SIGHT's rule), and the chosen director films outside
 *   them ("Outside the range, the chosen director films"): the one cut into a
 *   range comes when the car enters it and the one cut out of it when the car
 *   leaves it, each MIN_CUT_GAP s after the last cut at the earliest (the shot on
 *   screen holds until then); a shot that opens from nothing (a start, seek or
 *   switch) outside a range is the director's; 'none': no ranges.
 */
const FOLLOW_ALL = true;
const STRIP_W2 = true;
const STRIP_HOLD = false;
const TOGGLE_STILL = true;
const PHONE_LENS = 'pass';
const STILL_SIGHT = 'drawn';
const PHONE_STILL = 'ranges';
/**
 * TVD-3 L2 (PHONE_LENS 'pass'): the low shot's pass cut, metres before the lens's row (the first model event of a
 * mid-run phone low shot came 16–36 m before its lens on A0's frames; over the lab's 302 mid-run low shots the
 * events that read above 3 in a second came within 11 m of it, but on one Baku low that flashes from its pick:
 * tvd\a34\rules.md, L2), and the shortest low shot or cut gap (s) that L2 and PHONE_STILL leave on screen (a cut is
 * half a flash; LD-A26 item 1's "cuts >= 1 s apart").
 */
const L2_PASS = 40;
const MIN_CUT_GAP = 1;
/**
 * TVD-3 PHONE_STILL's ranges, per circuit: [from, to) metres along the lap, in pairs (the scan's 500 m segments and
 * the mcf path, where the phone heli failed the red-px A1 or its c3: tvd\a34\a0.md §3, rejudge-307.md §0).
 */
const PHONE_STILL_RANGES = Object.freeze({
    albert_park: Object.freeze([1000, 2000, 4500, 5000]),
    americas: Object.freeze([1000, 2000, 4000, 5000]),
    bahrain: Object.freeze([500, 2000, 4000, 5000]),
    baku: Object.freeze([0, 500, 1000, 3000, 3500, 4000]),
    catalunya: Object.freeze([500, 1000, 2000, 4000]),
    hungaroring: Object.freeze([0, 2500]),
    imola: Object.freeze([500, 2000]),
    interlagos: Object.freeze([0, 500, 1000, 1500]),
    jeddah: Object.freeze([0, 2500, 3000, 3500]),
    losail: Object.freeze([500, 1500, 4500, 5000]),
    marina_bay: Object.freeze([780, 1500]), // from 1000 until W7: a house hid the car from the heli at 843–924 m for 1.5 s
    miami: Object.freeze([1000, 1500, 3000, 3500, 4500, 5000]),
    monaco: Object.freeze([500, 3308]),
    rodriguez: Object.freeze([1000, 1500]),
    shanghai: Object.freeze([0, 2000]),
    silverstone: Object.freeze([0, 1500, 2500, 3000, 5000, 5500]),
    spa: Object.freeze([2500, 4000, 4500, 5000]),
    suzuka: Object.freeze([1000, 1500]),
    zandvoort: Object.freeze([0, 1000, 1500, 4000]),
});
/**
 * TVD-3c g1/g2 (LD-A36.6 item 2, scoped by X6 to the measured circuits): where the fixed cameras' own sight tests
 * count the drawn buildings and the gallery (STILL_SIGHT 'drawn' or 'car').
 */
const STILL_SIGHT_AT = Object.freeze(['baku']);
/**
 * TVD-3c T1 (LD-A36.10, data-scoped to Monaco 1,095–1,500 m): 'bore' films [from, to) metres from fixed cameras
 * inside the tunnel gallery (circuit.tunnel), one at each of `cams` metres, on the outer wall; 'none': no such camera.
 */
const TUNNEL_STILL = 'bore';
const TUNNEL_STILL_AT = Object.freeze({ monaco: Object.freeze({ from: 1095, to: 1500, cams: Object.freeze([1190, 1340, 1490]) }) });
/**
 * decor.js buildTunnel's gallery: its walls GALLERY_WALL m beyond the widest half width over its rows, GALLERY_HEIGHT m
 * high, the portal headers from GALLERY_HEADER m up; a bore camera BORE_INSET m inside the wall, BORE_HEIGHT m up.
 */
const GALLERY_WALL = 1.6;
const GALLERY_HEIGHT = 4.6;
const GALLERY_HEADER = 4.4;
const BORE_INSET = 0.8;
const BORE_HEIGHT = 3.6;
/**
 * TVD-3c (LD-A38.8, lifted by name: LD-A38.0 item 2 (f)): post slots whose side is pinned, per circuit, by the slot's row
 * (buildPosts' i) to the side W2's director gave it: on a straight LD-A6 item 5's dead-band side rule (TVD's form, LD-A22.7)
 * would put the slot on the other side, where its camera passes the car closer and sweeps a regular facade faster (A2-8:
 * Spa's opening post shot). Only the listed slot moves; the straight alternation goes on past it. LD-A131 §2 added two
 * whose view was blocked from the rule's side: a light mast 5 m before the lens at Las Vegas, a house wall at Yas Marina.
 */
const POST_SIDE_AT = Object.freeze({
    spa: Object.freeze({ 225: 1 }),
    baku: Object.freeze({ 450: 1 }),
    vegas: Object.freeze({ 495: -1 }), // 1980 m
    yas_marina: Object.freeze({ 1215: -1 }), // 4860 m
});
/**
 * LD-A131 §2 (the TV lens's list): the shot type of a slot by name, per circuit, by the slot's row (as POST_SIDE_AT),
 * where the cycle's own type showed no car for seconds: a low lens before a slow corner (Miami's flashed red as well).
 * Only the listed slot changes, the cycle goes on past it; an entry goes out alone. Miami's then belongs in ARMCO_OUT
 * (§0). Out since the PC read them (LD-A136 §4): Hungaroring 3420 m, Monaco 1260 and 1440 m, Suzuka 1080 m.
 * The helicopters of six circuits: from the ground those slots read 7 to 10 changes a second somewhere (25.12.2026): trees past bright
 * water (Montreal) or sky, on Medium, on the official ghost's lap or in the rain.
 */
const SLOT_TYPE_AT = Object.freeze({
    albert_park: Object.freeze({ 405: 'heli' }), // 1620 m
    imola: Object.freeze({ 855: 'post' }), // 3420 m
    marina_bay: Object.freeze({ 855: 'heli' }), // 3420 m
    miami: Object.freeze({ 855: 'post' }), // 3420 m
    red_bull_ring: Object.freeze({ 540: 'heli', 585: 'post' }), // 2160 and 2340 m
    rodriguez: Object.freeze({ 270: 'heli', 360: 'post' }), // 1080 and 1440 m
    shanghai: Object.freeze({ 855: 'heli' }), // 3420 m
    spa: Object.freeze({ 1350: 'heli' }), // 5400 m
    villeneuve: Object.freeze({ 765: 'post', 810: 'heli' }), // 3060 and 3240 m
    zandvoort: Object.freeze({ 855: 'post' }), // 3420 m
});
/**
 * W7 TV-CAR: inside PHONE_STILL's ranges (never under „Без мигащи ефекти") a fixed camera frames the stretch it films.
 * The lens stood 60 m behind the pass at a fixed 30°, so on 24 circuits the car was out of the picture or a dot for half
 * of these ranges' time. Now every FIT.step m of the lap offers a place on each side (PLACE.laterals, clear of things);
 * at a cut the place wins that sees the car the longest from where it is, on one aim and one zoom that hold that whole
 * stretch with the car never under FIT.sizes of the picture's width (the largest size that lasts FIT.hold s, else the
 * longest view), and the next cut comes where that stretch ends, not after the pass and not at the range's end. Still a camera that only cuts.
 * `out`: per circuit [from, to) metres, in pairs, that keep the lens as it was (a window whose read fails goes in here).
 * `also`: per circuit more places, in metres, where the grid of FIT.step offers none that sees the car (Baku 1570 to 1598 m, between the houses).
 * Not frozen: the selftest switches it off for the checks of the older lens.
 */
const FIT = { on: true, out: {}, also: { baku: [1632] }, step: 60, back: 300, sizes: [0.045, 0.035, 0.025], hold: 2.5, fovMin: 9, fovMax: 48, margin: 1.12, board: 1.55, streetUp: 4, bore: 45, boreEnd: 12, rows: 300 };
/**
 * W7 TV-CAR: the camera on the car by place, as metres of its slot (a multiple of POST_SPACING; the placement may stand
 * up to 40 m off it): the T-camera pitched down by so many degrees, and the slots the pod films. `on` is the one
 * line that switches it; a place that fails its read leaves its list (Baku 2700 and 4680, Imola 2700, Spa 2700) and
 * keeps the level T-camera. Not frozen: the selftest switches it off for the older checks. Never where the slot's stretch (170 m before it to 25 m past)
 * meets Monaco's tunnel or a roof over the road (Shanghai, Yas Marina).
 */
const TCAM_PITCH_AT = {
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
};
const POD_AT = {};
const CAR_LOOKS = { on: true, pitch: TCAM_PITCH_AT, pod: POD_AT };
/**
 * W7 TV-CAR: the roadside of W6 (scenery.js's group: tents, thickets, banks, walls, decks) is one merged mesh a stretch
 * and carries no tags, so the sight index samples its triangles every SCENERY_STEP m into the lowest and highest
 * point of each SCENERY_STEP m square. A square whose lowest point hangs SCENERY_HANG m over the ground (a palm's crown,
 * a deck) blocks between the two; a lone one (a trunk, a lamp: a moment) blocks nothing below them; any other is solid
 * from the ground up.
 */
const SCENERY_STEP = 2;
const SCENERY_HANG = 2.5;
/**
 * W7 TV-CAR: a slot's post so many metres higher, by the slot's row (as POST_SIDE_AT). On the street circuits 14 m up
 * instead of 10, where that shortens the time the car drives behind the catch fence by 0.3 s or more at the same place;
 * on Imola and Spa 12 m instead of 7 (Spa 3240 m: 14), over a barrier that hid the car.
 */
const POST_UP_AT = Object.freeze({
    baku: Object.freeze({ 45: 4, 495: 4, 630: 4, 720: 4, 900: 4, 945: 4, 990: 4, 1035: 4, 1125: 4, 1215: 4 }),
    imola: Object.freeze({ 450: 5, 855: 5 }),
    jeddah: Object.freeze({ 135: 4, 315: 4, 405: 4, 450: 4, 495: 4, 540: 4, 630: 4, 945: 4, 990: 4, 1395: 4, 1485: 4, 1530: 4 }),
    marina_bay: Object.freeze({ 45: 4, 135: 4, 225: 4, 315: 4, 405: 4, 450: 4, 495: 4, 540: 4, 630: 4, 720: 4, 810: 4, 900: 4, 990: 4, 1125: 4, 1215: 4 }),
    monaco: Object.freeze({ 45: 4, 135: 4, 225: 4, 405: 4, 450: 4, 495: 4, 540: 4, 630: 4, 720: 4 }),
    spa: Object.freeze({ 720: 5, 810: 7 }),
    vegas: Object.freeze({ 135: 4, 225: 4, 315: 4, 405: 4, 450: 4, 495: 4, 540: 4, 630: 4, 720: 4, 900: 4, 990: 4, 1125: 4, 1305: 4, 1395: 4, 1485: 4 }),
});
/**
 * W7 TV-CAR: a slot, by its row, that is cut to only once the car is so many metres before it (a desktop without „Без
 * мигащи ефекти"): farther out the barrier of a bend, its boards or a crown hide the car for more than a second. The
 * camera on screen, just passed, looks after the car until then, LATE_HOLD m at most.
 */
const LATE_HOLD = 125;
const LATE_AT = Object.freeze({
    bahrain: Object.freeze({ 855: 95 }), // 3420 m
    baku: Object.freeze({ 630: 112 }), // 2520 m
    hungaroring: Object.freeze({ 270: 94 }), // 1080 m
    imola: Object.freeze({ 855: 98 }), // 3420 m
    jeddah: Object.freeze({ 270: 72 }), // 1080 m
    monaco: Object.freeze({ 630: 130 }), // 2520 m
    shanghai: Object.freeze({ 765: 98 }), // 3060 m
    suzuka: Object.freeze({ 360: 100 }), // 1440 m
});
/**
 * W7 TV-CAR: the same ranges on a desktop, where every moving camera beside the road films a wall: Monaco's tunnel, from
 * the bore's own cameras (TUNNEL_STILL_AT) with the fitted lens. The T-camera there read 5 to 7 red flashes (LD-A136 §4),
 * a post outside shows no car for seven seconds. An empty table gives those back.
 */
const DESKTOP_STILL_RANGES = Object.freeze({ monaco: Object.freeze([1095, 1488]) });
const CAR_SLOT_HELI = ['red_bull_ring', 'suzuka'];
/** tvd-6h: the longest a lowPower heli films Las Vegas before it re-cuts (s, real time). */
const HELI_HOLD = 6;
/** tvd-6c: a fixed camera aims at the road this far before its own row (m) with this vertical FOV (degrees). */
const STILL_AIM = 60;
const STILL_FOV = 30;
/** The switches above, for the selftest (Game takes only createTvDirector, so the bundle drops the object). */
export const TV_GUARD = Object.freeze({
    follow: FOLLOW_ALL ? 'all' : 'calm',
    carSlotHeli: Object.freeze([...CAR_SLOT_HELI]),
    strip: STRIP_W2 ? 'w2' : STRIP_HOLD ? 'hold' : 'heli',
    toggle: TOGGLE_STILL ? 'still' : 'heli',
    heliHold: HELI_HOLD,
    still: Object.freeze({ aim: STILL_AIM, fov: STILL_FOV }),
    phone: PHONE_LENS,
    stillSight: STILL_SIGHT,
    pass: Object.freeze({ metres: L2_PASS, gap: MIN_CUT_GAP }),
    phoneStill: PHONE_STILL,
    phoneStillRanges: PHONE_STILL_RANGES,
    stillSightAt: STILL_SIGHT_AT,
    tunnelStill: TUNNEL_STILL,
    tunnelStillAt: TUNNEL_STILL_AT,
    postSideAt: POST_SIDE_AT,
    slotTypeAt: SLOT_TYPE_AT,
    fit: FIT,
    carLooks: CAR_LOOKS,
    desktopStillRanges: DESKTOP_STILL_RANGES,
    postUpAt: POST_UP_AT,
    lateAt: LATE_AT,
});

/** The director's `view` cells: the eased FOV (degrees), the heli's and parc fermé's orbit angles. */
const ZOOM = 0;
const HELI_ANGLE = 1;
const PARC_ANGLE = 2;

/** Parc fermé: бавна орбита около спрялата кола. */
const PARC_RADIUS = 9;
const PARC_HEIGHT = 1.6;
const PARC_RATE = 0.12;
/**
 * Where the still's lens (parcFermePose) stands, rad off the car's nose, the first that is between the walls: a front
 * three-quarter from either side, then a rear one. A finished car rolls out to the edge of the road and stops there:
 * from one fixed side a wall or a fence hid it on 11 of 24 circuits (E-4's fix round, 22.12.2026).
 */
const PARC_POSE_ANGLES = [-0.7, 0.7, -2.4, 2.4];
/** The still's lens keeps this far off a wall (m). */
const PARC_POSE_MARGIN = 0.3;

/** Марж около трибуна/пит, в който пост не се слага (m). */
const OBSTACLE_MARGIN = 6;

/**
 * Права: под тази средна кривина страната се редува вместо „вътрешна".
 * W3a (LD-A6 item 5): the alternation turns on the straights of the
 * contract-pinned centreline (track.curvature), and a slot takes the inside of
 * its corner only where the centreline and the racing line both bend. A new
 * racing line (W3b) then moves no post on a straight: on the racing line alone
 * a slot crossing this mean flipped every later straight post (158 posts over
 * 24 tracks between the W2 line and CORE #2's).
 */
const STRAIGHT_CURVATURE = 0.0025;

/** Секунди на записан кадър (60 Hz). */
const FRAME_SECONDS = 1 / 60;

/** Градска писта: ниският пост е пред мантинелата (0.9 m), високият — над нея. */
const STREET_LOW_LATERAL = 0.9;
const STREET_POST_EXTRA_HEIGHT = 3;

const UP = new THREE.Vector3(0, 1, 0);
const DEG = 180 / Math.PI;
/** setCamera's modes: 'tcam', 'pod' and 'heli' force that shot (LD-A106). */
const CAMERA_MODES = ['tv', 'chase', 'onboard', 'tcam', 'pod', 'heli'];

/**
 * @typedef {object} TvPost
 * @property {number} i Индекс на осевата линия
 * @property {'post'|'heli'|'low'|'tcam'} type  A car type sits where a 'post' would
 * @property {number} side +1 по нормалата (дясно), −1 обратно
 * @property {number} x
 * @property {number} y
 * @property {number} z
 * @property {number} reach How far ahead of the car (m along the track) choosePost may pick it (SIGHT.reach)
 * @property {boolean} clear Placed by the line of sight (a car slot off the car films from it, else from the heli)
 */

/**
 * @typedef {object} TvShot The shot's result, for the broadcast sound and the harnesses.
 * @property {'tv'|'heli'|'low'|'parc'|'chase'|'onboard'|'tcam'|'pod'} type  'tcam', 'pod': the camera on the car
 *           (W4.7: the pod on the left sidepod); a car post off the car is the heli's 'heli'
 * @property {number} fov Вертикалният FOV на камерата (градуси)
 * @property {number} distance Хоризонтално разстояние пост→кола (за звука)
 * @property {number} closing Скорост на сближаване към поста, m/s (+ = приближава)
 * @property {number} pan −1..1 — колата отляво/отдясно на камерата
 * @property {number} cuts Брой рязания от start() насам
 * @property {boolean} follow A heli on the orbit that rides with the car filmed this frame (TV_GUARD.follow):
 *           Game feeds the car's speed to the road under it; false on every other shot and after stop()
 */

/**
 * @typedef {object} TvDirectorOptions
 * @property {import('./car.js').CarRig} [rig] Ригът на болида — директорът го кара през replayDriver
 * @property {import('./camera.js').ChaseCamera} [chaseCamera] За реплей камери 'chase'/'onboard'
 * @property {THREE.Object3D} [halo] Halo силуетът — видим само в реплей режим 'onboard'
 * @property {THREE.Object3D} [helicopter] Хеликоптерът от декора (група) — реалната машина снима, щом е на
 *           по-малко от HELI_REAL_RANGE m (0: никога)
 * @property {Array<{cx: number, cz: number, radius: number, top: number, ring?: number[][]}>} [grandstandBounds] Трибуни
 *           (decor) — без постове вътре; an OSM stand's ring (to its top) is a line-of-sight obstacle instead
 * @property {{from: number, to: number, sign: number}} [pitRange] Пит комплексът (редове + страна)
 * @property {(x: number, z: number) => number} [groundHeight] Теренът (sampler.height) — постът да не потъне в хълм
 * @property {THREE.Object3D} [obstacles] The track's scene: its 'forest-*' instances and the meshes tagged
 *           userData.sight ({rings, height}: the OSM buildings; W4.4: TVS-GEO's structure tags, {rings, height,
 *           slabs}, a solid to its exact height, a deck between its slabs) block a post's line of sight, and the
 *           armco (userData.barrierTopY of the group that carries them) a low lens's; without them, W3's view
 * @property {boolean} [loop] true (по подразбиране): обиколката се върти; false: parc fermé в края
 * @property {boolean} [lowPower] The phone path (W3a TVD): every slot films from one continuous heli on a fixed
 *           bearing (TV_GUARD.phone 'heli'; 'pass': every slot but a low one, which ends with a cut to that heli
 *           before the car passes it; 'low': every slot but a low one), the fixed cameras inside the circuit's
 *           TV_GUARD.phoneStillRanges ('ranges'), and there is no car shot (no post-fx there, context MSAA only; the
 *           lab read posts and car shots as the flashing phone shots)
 * @property {number} [near] The camera's own near plane (m), which every shot off the car restores; default
 *           camera.near at creation. Game passes the one it built the camera with: the director is made when
 *           its chunk lands, and the live camera may be onboard (0.045) by then
 */

/**
 * @typedef {object} TvDirector
 * @property {boolean} active
 * @property {boolean} onCar True while the camera rides the car (a car shot placed it this frame; false
 *           on every other shot, after stop() and setCamera()): a view that moves with the car although
 *           cameraMode() says 'tv'. Read-only for Game
 * @property {number} cutSerial Integer, +1 on every discontinuity of the replay: start, seek, the
 *           loop wrap, the parc fermé halt, a TV post cut and a switch to the TV camera. Game reads it
 *           to drop the drivetrain's catch-up "shift" on such a frame and to reset post history
 *           (presentation only; never reset, so a reader keeps the last value it saw)
 * @property {import('./replayDriver.js').ReplayOut} car Състоянието на реплей колата (render + sim + out)
 * @property {TvShot} shot
 * @property {import('./drivetrain.js').Drivetrain} drivetrain Scratch трансмисия (обороти за broadcast звука)
 * @property {TvPost[]} posts
 * @property {(frames: Float32Array) => boolean} start
 * @property {(dt: number) => boolean} update Връща true в кадъра, в който обиколката свърши (wrap или parc fermé)
 * @property {() => void} stop
 * @property {(mode: 'tv'|'chase'|'onboard'|'tcam'|'pod'|'heli') => void} setCamera  'tcam', 'pod', 'heli' (LD-A106):
 *           that shot at every frame until the next call ('heli' on the following orbit); a car shot without the
 *           rig's anchor, or chase/onboard without a chase camera, is 'tv'
 * @property {(speed: number) => void} setSpeed 0.25..4, or exactly 0 (W4.9): the frame holds (pose, operator noise,
 *           springs, zoom, cut timers); a seek or a camera switch is still placed
 * @property {(fraction: number) => void} seek
 * @property {() => number} progress 0..1
 * @property {() => 'tv'|'chase'|'onboard'|'tcam'|'pod'|'heli'} cameraMode  A forced mode at every frame it films
 * @property {() => number} playbackSpeed
 * @property {(enabled: boolean) => void} setCarShots  Car-mounted shots on / off (Game: off under reduced
 *           motion or „Без мигащи ефекти"); off during a car shot cuts away at the next frame
 * @property {(on: boolean) => void} setFlickerSafe  „Без мигащи ефекти" (Game's #applyFlickerSafe): every TV
 *           shot from a fixed trackside camera that only cuts (TV_GUARD.toggle 'still'; 'heli': one continuous
 *           heli on a fixed bearing), no car shot; takes effect at the next frame
 * @property {(camera: THREE.PerspectiveCamera, aspect: number) => boolean} parcFermePose  The parc-fermé still's
 *           pose (W4.11): a three-quarter view of the car from PARC_RADIUS m at PARC_FOV on the short axis of
 *           `aspect`, written into `camera` (position, quaternion, fov; its matrices updated); the director's own
 *           camera and state untouched. The car is the rig where it stands on the screen: the replay's, or without a
 *           replay (before start(), after stop()) the live one. False, nothing written, without a rig or when no
 *           place around the car is between the walls
 * @property {() => void} dispose
 */

/**
 * @param {THREE.PerspectiveCamera} camera
 * @param {import('./track.js').Track} track
 * @param {object} circuit
 * @param {TvDirectorOptions} [options]
 * @returns {TvDirector}
 */
export function createTvDirector(camera, track, circuit, options = {}) {
    const rig = options.rig ?? null;
    const chaseCamera = options.chaseCamera ?? null;
    const halo = options.halo ?? null;
    const helicopter = options.helicopter ?? null;
    const loop = options.loop !== false;
    // The phone path (W3a TVD; no post-fx, context MSAA only): the lab read its posts and car shots as the
    // flashing phone shots, so every slot but a low one films from the heli (TVD-3 L1, PHONE_LENS 'heli': the
    // low ones too; L2, 'pass': a low one until its pass), and there is no car shot. TVD-2: Las Vegas keeps W2's
    // mix there under STRIP_W2, or re-cuts its heli under STRIP_HOLD.
    const lowPowerDevice = options.lowPower === true;
    const strip = lowPowerDevice && track.slug === 'vegas';
    const lowPower = lowPowerDevice && !(STRIP_W2 && strip);
    const stripHold = STRIP_HOLD && strip;
    // TVD-3 PHONE_STILL: this circuit's ranges on the phone path (none on a desktop, on Las Vegas under STRIP_W2, or
    // without the switch).
    const stillRanges = PHONE_STILL === 'ranges' && lowPower ? PHONE_STILL_RANGES[track.slug] ?? null : lowPowerDevice || !circuit?.tunnel ? null : DESKTOP_STILL_RANGES[track.slug] ?? null;
    const carSlotHeli = CAR_SLOT_HELI.includes(track.slug);
    const streetWalls = circuit?.streetWalls === true;
    const heliBack = streetWalls ? HELI_BACK_STREET : HELI_BACK;
    const driver = createReplayDriver(track, circuit);
    const car = createReplayOut();
    const drivetrain = createDrivetrain(false);
    const { count, spacing, length } = track;
    // TVD-3c g1/g2: the fixed cameras' own sight tests on this circuit (STILL_SIGHT_AT). T1: the bore's metres here
    // (on a circuit whose data carries the gallery), and the gallery as decor.js buildTunnel builds it: its rows, the
    // wall's lateral offset (the widest half width over them + GALLERY_WALL).
    const drawnSight = (STILL_SIGHT === 'drawn' || STILL_SIGHT === 'car') && STILL_SIGHT_AT.includes(track.slug);
    const boreAt = TUNNEL_STILL === 'bore' && circuit?.tunnel ? TUNNEL_STILL_AT[track.slug] ?? null : null;
    const gallery = (drawnSight || boreAt !== null) && circuit?.tunnel ? galleryOf(circuit.tunnel) : null;
    const roofOut = ROOF_OUT.includes(track.slug);
    // W4.4: ARMCO_OUT's slot rows on this circuit.
    const armcoOut = (ARMCO_OUT[track.slug] ?? []).map((metres) => Math.round(metres / spacing));
    // W4.7: the pod anchor, filled from the rig's front-left wheel at each cut to it (pod()).
    const pitchCam = { position: null, direction: [0, 0, 0], fovDeg: 70 };
    let raise = 0;
    const podCam = { position: [0, 0, 0], direction: POD_DIRECTION, fovDeg: 70 };

    const shot = {
        type: 'tv',
        fov: 48,
        distance: 0,
        closing: 0,
        pan: 0,
        cuts: 0,
        follow: false,
    };

    let posts = null;
    let sight = null;
    // TVD-3c: the fixed cameras' own index and posts (g1/g2: the slots placed by the placement rules on it; `placing`
    // while they are built) and T1's bore cameras; all made once, like the posts.
    let drawn = null;
    let stillList = null;
    let placing = false;
    // W4.4: set while buildPosts asks whether the armco alone empties a low slot, and while it places ARMCO_OUT's.
    let armcoOff = false;
    let bore = null;
    let inBore = false;
    // TVD-3c T1 (LD-A38.9): the last cut took a bore camera off screen (its exit cut), so the next cut waits MIN_CUT_GAP.
    let boreExit = false;
    // W7: the fitted cameras' places (once), and the two shots they film in turn (a cut needs another object).
    const fitOut = FIT.out[track.slug] ?? [];
    let fitList = null;
    let boreList = null;
    // W7: LATE_AT's slots here, each with its metres (filled with the posts).
    const lateSlots = [];
    const fitShots = [0, 1].map(() => ({ i: 0, type: 'post', side: 1, x: 0, y: 0, z: 0, reach: LOST_DISTANCE, clear: true, bore: false, until: 0, aspect: 0, fov: 0, ax: 0, ay: 0, az: 0 }));
    let frames = null;
    let frameCount = 0;
    let t = 0;
    let speed = 1;
    let mode = 'tv';
    let finished = false;
    let currentPost = null;
    let justCut = true;
    // Whether shot.distance holds the previous frame's (false after a start, seek, wrap or cut).
    let distanceValid = false;
    // Car shots: on / off, the anchor the current post films from (decided at
    // the cut, null = trackside), the per-type alternation, and the near plane
    // to restore. api.onCar: the camera carries the car's near plane and roll.
    let carShots = true;
    let carCam = null;
    // „Без мигащи ефекти" (setFlickerSafe): fixed cameras film (TOGGLE_STILL), else one continuous heli.
    let calm = false;
    // TVD-3 PHONE_STILL: the car is inside a range (the fixed cameras film the phone path), and a re-pick is due (the
    // state changed); the lens the shot on screen films with ('heli', 'low', 'post', 'still').
    let phoneStill = false;
    let repick = false;
    let shotLens = null;
    const carTurn = { tcam: 0 };
    // The heli across a post gap (choosePost); its position seeds the zoom like a post's would.
    const gapHeli = { i: 0, type: 'heli', side: 1, x: 0, y: 0, z: 0, reach: LOST_DISTANCE };
    // TVD-3 L2: the heli that films a low slot from the pass on (or one the low lens may not open on): that slot's
    // row, so the hold rules drop it with the slot, and a seed point ahead like the gap heli's.
    const passHeli = { i: 0, type: 'heli', side: 1, x: 0, y: 0, z: 0, reach: LOST_DISTANCE, clear: false };
    const externalNear = Number.isFinite(options.near) && options.near > 0 ? options.near : camera.near;

    // Пружината на оператора (позиция + скорост на точката на погледа).
    const lookPos = new THREE.Vector3();
    const lookVel = new THREE.Vector3();

    // Scratch — нула алокации на кадър. The operator's clock (s, real time),
    // the last slot change's and the last cut's time on it are typed-array
    // cells: a closure-captured `let` boxes every double stored into it.
    const effectTime = new Float64Array(3);
    // tvd-6c: the point a fixed camera aims at, set at its cut (none without TOGGLE_STILL).
    const stillAim = TOGGLE_STILL ? new THREE.Vector3() : null;
    // The zoom and the heli's and parc fermé's orbit angles, rewritten every
    // frame of their shots: cells for the same reason (step 6 r2: the low lens
    // zooms now, and its boxed zoom pushed it over the probe's ceiling).
    const view = new Float64Array([48, 0, 0]);
    const target = new THREE.Vector3();
    const camPos = new THREE.Vector3();
    const carPos = new THREE.Vector3();
    const scratch = new THREE.Vector3();

    const api = {
        active: false,
        onCar: false,
        cutSerial: 0,
        car,
        shot,
        drivetrain,
        get posts() {
            return ensurePosts();
        },
        start,
        update,
        stop,
        setCamera,
        setSpeed,
        seek,
        progress,
        cameraMode: () => mode,
        playbackSpeed: () => speed,
        setCarShots,
        setFlickerSafe,
        parcFermePose,
        dispose,
    };

    /**
     * @param {Float32Array} frames60 Кадри [x, z, heading] на 60 Hz (подредбата на sim.js)
     * @returns {boolean} Дали има какво да се пусне (≥ 2 кадъра)
     */
    function start(frames60) {
        const n = frames60 ? Math.floor(frames60.length / FRAME_STRIDE) : 0;
        if (n < 2) {
            return false;
        }
        frames = frames60;
        frameCount = n;
        t = 0;
        finished = false;
        currentPost = null;
        justCut = true;
        phoneStill = false;
        repick = false;
        inBore = false;
        boreExit = false;
        api.cutSerial++;
        distanceValid = false;
        shot.cuts = 0;
        view[HELI_ANGLE] = 0;
        view[PARC_ANGLE] = 0;
        carTurn.tcam = 0;
        driver.reset();
        ensurePosts();
        api.active = true;
        chaseCamera?.setMode(mode === 'onboard' ? 'onboard' : 'chase');
        if (halo !== null) {
            halo.visible = mode === 'onboard';
        }
        // Първият кадър да има какво да покаже: колата на старта, камерата
        // на първия пост напред — без изчакване на следващия update.
        driver.sample(frames, 0, car);
        if (rig !== null) {
            driver.applyToRig(rig, car, 1);
        }
        placeCamera(0);
        return true;
    }

    function stop() {
        api.active = false;
        frames = null;
        currentPost = null;
        finished = false;
        shot.follow = false;
        leaveCar();
    }

    /**
     * @param {boolean} enabled
     */
    function setCarShots(enabled) {
        carShots = enabled === true;
        if (!carShots && carCam !== null) {
            // Off mid-shot (reduced motion): cut to a trackside post at the next frame.
            currentPost = null;
        }
    }

    /**
     * „Без мигащи ефекти" (W3a TVD, LD-3 / LD-A16): on, fixed trackside cameras
     * film (TOGGLE_STILL, TVD-2's tvd-6c): clear posts only, no pan, zoom or
     * follow, no car shot; each holds until the car has passed it and then cuts,
     * so the car crosses a still frame (TVD-3: the cut waits for the next
     * camera's line of sight, STILL_SIGHT). Without TOGGLE_STILL every slot
     * films from one heli and a new slot is no cut (one slow orbit). Takes effect
     * at the next frame (one cut); a call that changes nothing cuts nothing (Game
     * re-applies its settings through #applyFlickerSafe).
     *
     * @param {boolean} on
     */
    function setFlickerSafe(on) {
        const next = on === true;
        if (next !== calm) {
            calm = next;
            currentPost = null;
        }
    }

    /**
     * The camera leaves the car: the external near plane and the world up
     * back (a no-op unless a car shot set them), and no anchor until the next cut.
     */
    function leaveCar() {
        carCam = null;
        if (api.onCar) {
            api.onCar = false;
            camera.up.copy(UP);
            camera.near = externalNear;
            camera.updateProjectionMatrix();
        }
    }

    /**
     * @param {'tv'|'chase'|'onboard'|'tcam'|'pod'|'heli'} next 'tcam', 'pod', 'heli': that shot at every frame
     *        (LD-A106), whatever setCarShots and the car's speed say (an explicit pick, like 'onboard')
     */
    function setCamera(next) {
        if (!CAMERA_MODES.includes(next)) {
            return;
        }
        if (((next === 'chase' || next === 'onboard') && chaseCamera === null) || (next === 'tcam' && !rig?.descriptors.cams?.tcam) || (next === 'pod' && !rig?.descriptors.wheels?.fl)) {
            next = 'tv';
        }
        if (next === mode) {
            return;
        }
        mode = next;
        // Before the chase camera takes over: it sets its own near only when it differs from its target.
        leaveCar();
        chaseCamera?.setMode(mode === 'onboard' ? 'onboard' : 'chase');
        if (mode === 'chase' || mode === 'onboard') {
            chaseCamera.snap(car, car.surface);
        } else {
            currentPost = null;
            justCut = true;
            api.cutSerial++;
        }
        // Chase камерата показва halo-то по своя режим; в ТВ кадъра то няма
        // място, а stopReplay го връща по живия cameraMode.
        if (halo !== null) {
            halo.visible = mode === 'onboard';
        }
    }

    /**
     * @param {number} value
     */
    function setSpeed(value) {
        speed = value === 0 ? 0 : Number.isFinite(value) ? clamp(value, 0.25, 4) : 1;
    }

    /**
     * @param {number} fraction 0..1
     */
    function seek(fraction) {
        if (frames === null) {
            return;
        }
        t = clamp(fraction, 0, 1) * (frameCount - 1 - 1e-6);
        finished = false;
        driver.reset();
        currentPost = null;
        boreExit = false;
        justCut = true;
        api.cutSerial++;
        distanceValid = false;
        driver.sample(frames, t, car);
        if (mode === 'chase' || mode === 'onboard') {
            chaseCamera.snap(car, car.surface);
        }
    }

    /**
     * @returns {number}
     */
    function progress() {
        return frameCount > 1 ? t / (frameCount - 1) : 0;
    }

    /**
     * @param {number} dt
     * @returns {boolean} true в кадъра на края на обиколката
     */
    function update(dt) {
        if (!api.active || frames === null) {
            return false;
        }
        if (speed === 0) {
            // W4.9: a held frame. No clock moves (the replay's, the operator's noise and cut timers), nor a spring or
            // the zoom (dt 0); the rig takes the car again (a seek while held), and a seek or switch is placed.
            if (rig !== null) {
                driver.applyToRig(rig, car, 0);
            }
            placeCamera(0);
            return false;
        }

        effectTime[0] += dt;
        let done = false;

        if (!finished) {
            // 60 кадъра/секунда реално време × скорост на възпроизвеждане, on a
            // 1e-6 frame grid (LD-A4): summed frame times put t on an even frame ± a
            // few 1e-13 at 30 fps, and the frame pair the driver takes the speed from
            // flipped with the clock's last bit. One store a frame, as before (a
            // second store of a captured double would box).
            t = Math.round((t + dt * (1 / FRAME_SECONDS) * speed) * 1e6) / 1e6;
            if (t >= frameCount - 1) {
                done = true;
                if (loop) {
                    t -= frameCount - 1;
                    driver.reset();
                    distanceValid = false;
                    // TVD-3: the wrap is a discontinuity of its own, so L2's and PHONE_STILL's next cut keeps
                    // MIN_CUT_GAP from it as from a cut (a range that starts on the line: Baku). The only other
                    // reader of the last cut's time is STRIP_HOLD's heli timer, which no candidate switches on.
                    effectTime[2] = effectTime[0];
                } else {
                    t = frameCount - 1 - 1e-6;
                    finished = true;
                }
                // The car jumps back to the line (or halts in parc fermé):
                // the scratch drivetrain catches up in one update.
                api.cutSerial++;
            }
            driver.sample(frames, t, car);
            if (finished) {
                driver.halt(car);
                view[PARC_ANGLE] = Math.atan2(camera.position.x - car.x, camera.position.z - car.z);
            }
        } else {
            done = true;
        }

        if (rig !== null) {
            driver.applyToRig(rig, car, dt);
        }
        updateDrivetrain(drivetrain, car.vForward, car.throttle, dt);

        placeCamera(dt);

        return done;
    }

    /**
     * Камерата за този кадър според режима.
     *
     * @param {number} dt
     */
    function placeCamera(dt) {
        if (finished) {
            parcFerme(dt);
        } else if (mode === 'chase' || mode === 'onboard') {
            chaseShot(dt, mode);
        } else if (mode === 'tcam' || mode === 'pod') {
            // LD-A106: the forced car shot.
            carCam = mode === 'pod' ? pod() : rig.descriptors.cams?.tcam ?? null;
            if (carCam !== null) {
                carShot(dt);
            } else {
                tvShot(dt);
            }
        } else {
            tvShot(dt);
        }
    }

    /**
     * The chase camera's frame: it smooths in replay time, so a 0.5×/2× replay frames like live play (W1.1
     * feed-forward), onboard in real time.
     *
     * @param {number} dt
     * @param {'chase'|'onboard'} view
     */
    function chaseShot(dt, view) {
        chaseCamera.update(view === 'chase' ? dt * speed : dt, car, car, car, view);
        shot.type = view;
        shot.follow = false;
        camera.updateMatrixWorld();
        finishShot(dt);
    }

    /**
     * W4.7: the pod anchor (POD) on the rig's front-left wheel, or null without one.
     *
     * @returns {{position: number[], direction: number[], fovDeg: number}|null}
     */
    function pod() {
        const fl = rig?.descriptors.wheels?.fl;
        if (!fl) {
            return null;
        }
        const p = podCam.position;
        p[0] = fl.hub[0] * POD[0];
        p[1] = fl.hub[1] + fl.radius * POD[1];
        p[2] = fl.hub[2] + fl.radius * POD[2];
        return podCam;
    }

    /**
     * W7: the camera on the car for the slot at `metres` (TCAM_PITCH_AT, POD_AT), else the level T-camera as it came.
     */
    function lookAt(cam, metres) {
        if (POD_AT[track.slug]?.includes(metres)) {
            return pod() ?? cam;
        }
        const down = TCAM_PITCH_AT[track.slug]?.[metres] ?? 0;
        if (down === 0) {
            return cam;
        }
        const [x, y, z] = cam.direction;
        const flat = Math.hypot(x, z);
        const angle = Math.atan2(y, flat) - down / DEG;
        pitchCam.position = cam.position;
        pitchCam.fovDeg = cam.fovDeg;
        pitchCam.direction[0] = (x / flat) * Math.cos(angle);
        pitchCam.direction[1] = Math.sin(angle);
        pitchCam.direction[2] = (z / flat) * Math.cos(angle);
        return pitchCam;
    }

    /**
     * The lens a slot films with: its own type, a car slot off the car its tower
     * where the line of sight let it stand (else the heli; on CAR_SLOT_HELI the
     * heli); flicker-safe always the heli (TOGGLE_STILL: a fixed camera), the
     * phone path the heli (W3a TVD: on the lab the heli and low shots read
     * calmest, posts and car shots highest), a low slot too under PHONE_LENS
     * 'heli' (TVD-3 L1: the scan's phone 7–9 sat in the low shot); inside a
     * PHONE_STILL range a fixed camera, as under the toggle (TVD-3).
     *
     * @param {TvPost} post
     * @returns {'post'|'heli'|'low'|'still'}
     */
    function lensOf(post) {
        if (calm || phoneStill) {
            return TOGGLE_STILL ? 'still' : 'heli';
        }
        if (lowPower && (PHONE_LENS === 'heli' || post.type !== 'low')) {
            return 'heli';
        }
        return post.type === 'tcam' ? (post.clear && !carSlotHeli ? 'post' : 'heli') : post.type;
    }

    /**
     * tvd-6c: a slot a fixed camera may film from: a post (a car slot placed like
     * one) whose line of sight was tested clear; never a low lens (the car would
     * sweep the frame beside it) or a heli slot (placed blind).
     *
     * @param {TvPost} post
     * @returns {boolean}
     */
    function stillCamera(post) {
        return post.clear === true && (post.type === 'post' || post.type === 'tcam');
    }

    /**
     * TVD-3 F6 (LD-A34.7 item 2): whether a cut to this fixed camera may happen
     * now (STILL_SIGHT). 'row' (m1): the director's own rowHidden shows the
     * camera's line to the car's current road row clear (crowns, buildings, the
     * ground, a crest of the road between them); 'reach' (m2): the car is inside
     * the camera's sight-tested reach (choosePost's waiting camera is not).
     * Placement's rule: no obstacles indexed, nothing hides. Any other pick (the
     * gap heli on a lap without fixed cameras) may always be cut to.
     *
     * @param {TvPost} post
     * @param {number} carIndex
     * @returns {boolean}
     */
    function stillSees(post, carIndex) {
        if (STILL_SIGHT === 'none' || !stillCamera(post)) {
            return true;
        }
        if (STILL_SIGHT !== 'row') {
            // 'reach' (m2, g0), 'drawn' (g1): the car inside the camera's reach (a g1/g2 fixed camera's and a bore
            // camera's own); 'car' (g2) where the drawn tests act (STILL_SIGHT_AT, a bore camera): also the camera's
            // line to the car itself clear.
            if (aheadMeters(post, carIndex) > post.reach) {
                return false;
            }
            if (STILL_SIGHT !== 'car' || !(drawnSight || post.bore === true)) {
                return true;
            }
            const behind = (((post.i - carIndex) % count) + count) % count;
            return !stillHidden(post.i, post.i - behind, post.x, post.y, post.z, car.x, car.y + 0.8, car.z);
        }
        const index = sightIndex();
        // The car's row counted back from the camera's (rowHidden walks the rows between, crests included).
        const behind = (((post.i - carIndex) % count) + count) % count;
        return sightless(index) || !rowHidden(index, post.i, post.i - behind, post.x, post.y, post.z, false, post.type === 'low');
    }

    /**
     * TVD-3 PHONE_STILL: the car's lap metre lies in one of this circuit's ranges.
     *
     * @param {number} metres
     * @returns {boolean}
     */
    function inStillRange(metres, ranges = stillRanges) {
        for (let k = 0; k + 1 < ranges.length; k += 2) {
            if (metres >= ranges[k] && metres < ranges[k + 1]) {
                return true;
            }
        }
        return false;
    }

    /**
     * W7: the places a fitted camera may stand (FIT.step), in the ranges and up to FIT.back m past one: on each side the
     * first of PLACE.laterals clear of things.
     *
     * @returns {TvPost[]} Each with `view`, filled at its first use (fitView)
     */
    function fitCams() {
        if (fitList !== null) {
            return fitList;
        }
        fitList = [];
        const index = drawnSight ? drawnIndex() : sightIndex();
        raise = streetWalls ? FIT.streetUp : 0;
        const rows = (FIT.also[track.slug] ?? []).map((metres) => Math.round(metres / spacing) % count);
        for (let i = 0; i < count; i += Math.max(1, Math.round(FIT.step / spacing))) {
            rows.push(i);
        }
        for (const i of rows) {
            if (!inStillRange(i * spacing) && !inStillRange((i * spacing - FIT.back / 2 + length) % length) && !inStillRange((i * spacing - FIT.back + length) % length)) {
                continue;
            }
            for (const side of [1, -1]) {
                for (const offset of PLACE.laterals) {
                    const cam = makePost(i, 'post', side, options.grandstandBounds ?? [], options.pitRange ?? null, offset, false);
                    if (cam !== null && !obstructed(index, cam.x, cam.y, cam.z) && !crowded(cam.x, cam.y, cam.z) && !overRoad(cam.x, cam.z)) {
                        fitList.push(cam);
                        break;
                    }
                }
            }
        }
        raise = 0;
        return fitList;
    }

    /**
     * W7: the fitted lens's places in the bore: every FIT.bore m on either wall, borePosts' inset and height (its three
     * cameras alone lose the car behind the bend after each of them).
     *
     * @returns {TvPost[]}
     */
    function fitBore() {
        if (boreList === null) {
            boreList = [];
            for (let metres = boreAt?.from ?? Infinity; gallery !== null && metres <= boreAt.to; metres += FIT.bore) {
                const i = Math.round(metres / spacing) % count;
                for (const side of [1, -1]) {
                    const lateral = side * (gallery.wall - BORE_INSET);
                    boreList.push({ i, type: 'post', side, x: track.xs[i] + track.nx[i] * lateral, y: track.ys[i] - lateral * track.bankSlope[i] + BORE_HEIGHT, z: track.zs[i] + track.nz[i] * lateral, bore: true });
                }
            }
        }
        return boreList;
    }

    /**
     * @returns {boolean} The point lies over any stretch of the road or its verge (a lens beside one straight can stand on the next)
     */
    function overRoad(x, z) {
        for (let j = 0; j < count; j += 2) {
            if (planar(x - track.xs[j], z - track.zs[j]) < track.halfWidths[j] + 4) {
                return true;
            }
        }
        return false;
    }

    /**
     * W7: what a place sees of the road before it, row by row back to FIT.back m: the bearing off its view up the road,
     * the slope, and the car's width there (radians; 0: hidden). `rows` more of them now (fitAhead), all by default.
     *
     * @param {TvPost} cam
     * @param {number} [rows]
     * @returns {Float32Array}
     */
    function fitView(cam, rows = Infinity) {
        const all = Math.round(FIT.back / spacing) + 1;
        if (!cam.view) {
            const j = (((cam.i - Math.round(STILL_AIM / spacing)) % count) + count) % count;
            cam.view = new Float32Array(all * 3);
            cam.yaw = Math.atan2(track.xs[j] - cam.x, track.zs[j] - cam.z);
            cam.known = 0;
        }
        const { view } = cam;
        for (const end = Math.min(all, cam.known + rows); cam.known < end; cam.known++) {
            const k = cam.known;
            const j = (((cam.i - k) % count) + count) % count;
            const next = (j + 1) % count;
            const dx = track.xs[j] - cam.x;
            const dz = track.zs[j] - cam.z;
            const flat = Math.hypot(dx, dz);
            const yaw = Math.atan2(dx, dz) - cam.yaw;
            const across = Math.atan2(track.xs[next] - track.xs[j], track.zs[next] - track.zs[j]) - cam.yaw - yaw;
            // Every other row is tested (8 m), the one between takes its answer.
            const hidden = k % 2 === 1 ? view[k * 3 - 1] === 0 : stillHidden(cam.i, cam.i - k, cam.x, cam.y, cam.z, track.xs[j], track.ys[j] + 0.8, track.zs[j]) || (cam.bore !== true && behindBoards(cam, j));
            view[k * 3] = yaw - 2 * Math.PI * Math.round(yaw / (2 * Math.PI));
            view[k * 3 + 1] = Math.atan2(track.ys[j] + 0.6 - cam.y, flat);
            view[k * 3 + 2] = hidden ? 0 : (2 * Math.abs(Math.cos(across)) + 5.2 * Math.abs(Math.sin(across))) / flat;
        }
        return view;
    }

    /**
     * W7: a few rows a frame (FIT.rows a second) of the views the next cuts will ask for, so no cut on a phone waits for
     * them (a seek may).
     *
     * @param {number} carIndex
     * @param {number} dt
     */
    function fitAhead(carIndex, dt) {
        const all = Math.round(FIT.back / spacing) + 1;
        for (const list of [fitBore(), fitCams()]) {
            for (const cam of list) {
                if ((((cam.i - carIndex) % count) + count) % count < 2 * all && cam.known !== all) {
                    fitView(cam, Math.ceil(FIT.rows * dt * speed));
                    return;
                }
            }
        }
    }

    /**
     * W7: the barrier beside road row j, with the boards on it (FIT.board m over the road), stands before the car: the
     * line from the row out to the lens, against the wall line of the row nearest to each step (rowHidden's armco test
     * takes the interpolated one, wrong on a curve).
     *
     * @returns {boolean}
     */
    function behindBoards(cam, j) {
        const { armco } = sightIndex();
        const span = planar(cam.x - track.xs[j], cam.z - track.zs[j]);
        for (let out = SIGHT.step; armco && out < span; out += SIGHT.step) {
            const s = out / span;
            const x = track.xs[j] + (cam.x - track.xs[j]) * s;
            const y = track.ys[j] + 0.8 + (cam.y - track.ys[j] - 0.8) * s;
            const z = track.zs[j] + (cam.z - track.zs[j]) * s;
            if (y > track.ys[j] + 4) {
                break;
            }
            const r = nearestRow(x, z, j - 16, j + 17);
            const lateral = (x - track.xs[r]) * track.nx[r] + (z - track.zs[r]) * track.nz[r];
            const over = lateral > 0 ? lateral - track.wallRight[r] : -lateral - track.wallLeft[r];
            const top = armco[r * 2 + (lateral > 0 ? 1 : 0)];
            if (over > 0 && over < 2 * SIGHT.step && y < Math.max(top, track.ys[r] + FIT.board)) {
                return true;
            }
        }
        return false;
    }

    /**
     * W7: the fitted camera for the car where it is now (FIT), or null when no place sees it.
     *
     * @param {number} carIndex
     * @returns {TvPost|null}
     */
    function fitPost(carIndex) {
        const shot = fitShots[currentPost === fitShots[0] ? 1 : 0];
        shot.bore = inBore;
        const aspect = camera.aspect || 16 / 9;
        const rows = Math.round(FIT.back / spacing);
        const wanted = Math.max(1, (FIT.hold * Math.abs(car.vForward)) / spacing);
        let longest = 0;
        for (const size of FIT.sizes) {
            for (const cam of inBore ? fitBore() : fitCams()) {
                const ahead = (((cam.i - carIndex) % count) + count) % count;
                // Not the place on screen: the same view a little closer reads as a jump.
                if (ahead > rows || (currentPost !== null && cam.x === currentPost.x && cam.z === currentPost.z)) {
                    continue;
                }
                fitView(cam);
                let left = Infinity;
                let right = -Infinity;
                let down = Infinity;
                let up = -Infinity;
                let least = Infinity;
                for (let k = ahead; k >= 0; k--) {
                    const wide = cam.view[k * 3 + 2];
                    if (wide === 0) {
                        break;
                    }
                    left = Math.min(left, cam.view[k * 3] - wide / 2);
                    right = Math.max(right, cam.view[k * 3] + wide / 2);
                    down = Math.min(down, cam.view[k * 3 + 1] - wide / 4);
                    up = Math.max(up, cam.view[k * 3 + 1] + wide / 4);
                    least = Math.min(least, wide);
                    // The half height of the picture (a tangent) that holds the stretch so far.
                    const half = Math.max((Math.tan(Math.min((right - left) / 2, 1.2)) * FIT.margin) / aspect, Math.tan((up - down) / 2) * FIT.margin, Math.tan(FIT.fovMin / DEG / 2) / Math.min(aspect, 1));
                    if (2 * half * aspect * size > least || Math.min(aspect, 1) * half > Math.tan(FIT.fovMax / DEG / 2)) {
                        break;
                    }
                    if (ahead - k > longest) {
                        longest = ahead - k;
                        shot.i = cam.i;
                        shot.side = cam.side;
                        shot.x = cam.x;
                        shot.y = cam.y;
                        shot.z = cam.z;
                        shot.until = (((carIndex + longest) % count) + count) % count;
                        shot.fov = 2 * Math.atan(half * Math.min(aspect, 1)) * DEG;
                        const yaw = cam.yaw + (left + right) / 2;
                        shot.ax = cam.x + Math.sin(yaw) * 50;
                        shot.ay = cam.y + Math.tan((up + down) / 2) * 50;
                        shot.az = cam.z + Math.cos(yaw) * 50;
                    }
                }
            }
            if (longest >= wanted) {
                break;
            }
        }
        shot.aspect = camera.aspect;
        return longest > 0 ? shot : null;
    }

    /**
     * TVD-3c: the tunnel gallery as decor.js buildTunnel builds it (its rows by the track's spacing, its walls the
     * widest half width over them + GALLERY_WALL off the centreline).
     *
     * @param {{from: number, to: number}} tunnel
     * @returns {{from: number, to: number, wall: number}}
     */
    function galleryOf(tunnel) {
        const from = Math.round(tunnel.from / spacing);
        const to = Math.round(tunnel.to / spacing);
        let half = 0;
        for (let r = from; r <= to; r++) {
            half = Math.max(half, track.halfWidths[((r % count) + count) % count]);
        }
        return { from, to, wall: half + GALLERY_WALL };
    }

    /**
     * TVD-3c g1/g2/T1: the fixed cameras' own line test from the lens at x, y, z (row i) to the point tx, ty, tz (a road
     * row + 0.8 m, or the car), the target's row counted as `row`: the drawn-height index (g1/g2, else the director's
     * own), the ground and a crest of the road between, all SIGHT.end m short of the target as rowHidden; and the
     * gallery to the target itself: the line crosses a wall or the ceiling where, between two samples inside the
     * gallery's rows, it passes into or out of the bore (|lateral| < the wall, under the ceiling), and a portal's
     * header where it passes an end of the gallery 4.4 m up or more.
     *
     * @returns {boolean}
     */
    function stillHidden(i, row, x, y, z, tx, ty, tz) {
        const index = drawnSight ? drawnIndex() : sightIndex();
        const span = planar(tx - x, tz - z);
        let was = 0;
        for (let along = SIGHT.step; along < span - 0.5; along += SIGHT.step) {
            const t = along / span;
            const px = x + (tx - x) * t;
            const py = y + (ty - y) * t;
            const pz = z + (tz - z) * t;
            const r = (((i + Math.round((row - i) * t)) % count) + count) % count;
            if (along < span - SIGHT.end && ((index.cells.size > 0 && obstructed(index, px, py, pz)) || options.groundHeight?.(px, pz) > py || track.ys[r] > py)) {
                return true;
            }
            if (gallery !== null) {
                // 0: outside the gallery's rows; 1: in its rows, in the bore; 2: in its rows, outside the bore.
                const up = py - track.ys[r];
                const now = !rowInRange(r, gallery.from, gallery.to) ? 0 : Math.abs((px - track.xs[r]) * track.nx[r] + (pz - track.zs[r]) * track.nz[r]) < gallery.wall && up < GALLERY_HEIGHT ? 1 : 2;
                if ((was === 1 && now === 2) || (was === 2 && now === 1) || (was + now === 1 && up >= GALLERY_HEADER)) {
                    return true;
                }
                was = now;
            }
        }
        return false;
    }

    /**
     * TVD-3c g1/g2: the fixed cameras' index on STILL_SIGHT_AT's circuits: the director's own (sightIndex) with each OSM
     * building at the height mesh.js buildFacades extrudes it (its `roof`, sightIndex's 0.75 × height otherwise); a
     * structure tag (W4.4) is at its exact height in both.
     *
     * @returns {{cells: Map<number, number[]>, discs: number[], rings: Array<{ring: number[][], top: number}>, armco?: Float32Array|null}}
     */
    function drawnIndex() {
        if (drawn === null) {
            const own = sightIndex();
            drawn = { cells: own.cells, discs: own.discs, armco: own.armco, tops: own.tops, rings: own.rings.map((e) => (e.roof === undefined ? e : { ring: e.ring, top: e.roof, stand: false })) };
        }
        return drawn;
    }

    /**
     * TVD-3c g1/g2: stillHidden to the road row `metres` along the track from the lens's row i (+ 0.8 m).
     *
     * @returns {boolean}
     */
    function stillRowHidden(i, metres, x, y, z) {
        const row = i + Math.round(metres / spacing);
        const j = ((row % count) + count) % count;
        return stillHidden(i, row, x, y, z, track.xs[j], track.ys[j] + 0.8, track.zs[j]);
    }

    /**
     * TVD-3c g1/g2: the fixed cameras' placement (stillPosts) on the drawn index and the gallery, sightBlocked's and
     * sightReach's rules: a lens in an obstacle, or a SIGHT.rows row seen through one, is blocked; the reach is the
     * last SIGHT.reach row it sees clear, in order (PICK_MAX when the first is hidden, LOST_DISTANCE when none is).
     *
     * @returns {boolean}
     */
    function stillBlocked(i, x, y, z) {
        const index = drawnIndex();
        return (index.cells.size > 0 && obstructed(index, x, y, z)) || SIGHT.rows.some((metres) => stillRowHidden(i, metres, x, y, z));
    }

    /**
     * @returns {number} Metres along the track (stillBlocked's partner)
     */
    function stillReach(i, x, y, z) {
        let reach = PICK_MAX;
        for (const metres of SIGHT.reach) {
            if (stillRowHidden(i, metres, x, y, z)) {
                return reach;
            }
            reach = -metres;
        }
        return LOST_DISTANCE;
    }

    /**
     * TVD-3c g1/g2: the fixed cameras of STILL_SIGHT_AT's circuits (once): every slot placed by ensurePosts' own rules
     * with the sight tests on the drawn obstacles (stillBlocked, stillReach); the posts every other view films from
     * stay as they are.
     *
     * @returns {TvPost[]}
     */
    function stillPosts() {
        if (stillList === null) {
            placing = true;
            stillList = buildPosts();
            placing = false;
        }
        return stillList;
    }

    /**
     * TVD-3c T1: the bore's fixed cameras (once): at each of boreAt.cams metres, BORE_INSET m inside the gallery's wall
     * on the side that sees farther back up the bore (its outer wall in a bend), BORE_HEIGHT m over the road; its reach
     * the metres back up the bore (in 10 m steps) to which its line to the road stays clear (stillHidden).
     *
     * @returns {TvPost[]}
     */
    function borePosts() {
        if (bore !== null) {
            return bore;
        }
        bore = [];
        if (boreAt === null || gallery === null) {
            return bore;
        }
        for (const metres of boreAt.cams) {
            const i = (((Math.round(metres / spacing)) % count) + count) % count;
            let best = null;
            for (const side of [-1, 1]) {
                const lateral = side * (gallery.wall - BORE_INSET);
                const x = track.xs[i] + track.nx[i] * lateral;
                const z = track.zs[i] + track.nz[i] * lateral;
                const y = track.ys[i] - lateral * track.bankSlope[i] + BORE_HEIGHT;
                let reach = 0;
                for (let back = 10; back <= LOST_DISTANCE; back += 10) {
                    const j = (((i - Math.round(back / spacing)) % count) + count) % count;
                    if (stillHidden(i, i - Math.round(back / spacing), x, y, z, track.xs[j], track.ys[j] + 0.8, track.zs[j])) {
                        break;
                    }
                    reach = back;
                }
                if (best === null || reach > best.reach) {
                    best = { i, type: 'post', side, x, y, z, reach, clear: true, bore: true };
                }
            }
            bore.push(best);
        }
        return bore;
    }

    /**
     * TVD-3 L2 (PHONE_LENS 'pass'): whether a low slot the phone path picks films with the low lens: the car at
     * least PICK_MIN out (the pick window, never a near fallback after a seek), MIN_CUT_GAP s or more of shot before
     * the pass cut at the car's speed, the last cut that long ago while a camera is on screen (after a start or seek
     * nothing is), and the lens's line to the car's road row clear of the ground (the terrain sampler and the road's
     * own crest; rowHidden's walk without crowns and buildings, which the placement already tested toward the lens's
     * approach).
     *
     * @param {TvPost} post
     * @param {number} carIndex
     * @param {boolean} onScreen A camera is on screen (the cut would follow its shot)
     * @returns {boolean}
     */
    function lowFits(post, carIndex, onScreen) {
        const ahead = aheadMeters(post, carIndex);
        if (ahead < PICK_MIN || ahead - L2_PASS < Math.abs(car.vForward) * MIN_CUT_GAP || (onScreen && effectTime[0] - effectTime[2] < MIN_CUT_GAP - 1e-9)) {
            return false;
        }
        const behind = (((post.i - carIndex) % count) + count) % count;
        return !rowHidden(sightIndex(), post.i, post.i - behind, post.x, post.y, post.z, true);
    }

    /**
     * TVD-3 L2: the following heli for a low slot (from the pass on, or a slot the low lens may not open on).
     *
     * @param {TvPost} post
     * @returns {TvPost}
     */
    function passHeliFor(post) {
        passHeli.i = post.i;
        passHeli.side = post.side;
        // Where a post would stand ahead (as the gap heli), so its long-lens seed opens the heli like a heli slot's.
        passHeli.x = car.x + Math.sin(car.heading) * PICK_MAX;
        passHeli.y = post.y;
        passHeli.z = car.z + Math.cos(car.heading) * PICK_MAX;
        return passHeli;
    }

    /**
     * Кадър от крайпътен пост / хеликоптер / нисък ъгъл.
     *
     * @param {number} dt
     */
    function tvShot(dt) {
        const carIndex = car.trackIndexHint;
        carPos.set(car.x, car.y + 0.6, car.z);
        if (stillRanges !== null) {
            // TVD-3 PHONE_STILL: in a range the fixed cameras film, outside it the chosen director (LD-A34.2 item 2;
            // the fix round: no fixed camera past a range's end, none before its start). The car crossing an edge
            // re-picks: the cut in or out comes MIN_CUT_GAP s after the last cut at the earliest, and the shot on
            // screen holds until then.
            // W7: past a range's end the fitted camera on screen films its stretch out (a new one came and went in a second).
            const inside = !calm && (inStillRange(car.distance) || (lowPowerDevice && phoneStill && currentPost?.until !== undefined && !dropped(currentPost, carIndex)));
            if (FIT.on && !calm) {
                fitAhead(carIndex, dt);
            }
            if (inside !== phoneStill) {
                phoneStill = inside;
                repick = true;
            }
        }
        // tvd-6c: under „Без мигащи ефекти" only fixed cameras film (TVD-3: inside PHONE_STILL's ranges too).
        const still = TOGGLE_STILL && (calm || phoneStill);
        if (boreAt !== null) {
            // TVD-3c T1: with fixed cameras filming, the bore's metres are the bore cameras'; crossing an end re-picks.
            // W7: the fitted lens leaves the bore a little early, or its last shot opens where the car drives out of it.
            const inside = still && car.distance >= boreAt.from && car.distance < boreAt.to - (FIT.on && !calm ? FIT.boreEnd : 0);
            if (inside !== inBore) {
                inBore = inside;
                repick = true;
            }
        }
        // TVD-3c T1: a cut into, inside or out of the bore waits MIN_CUT_GAP from the last cut, under the toggle too; so
        // does the cut that follows the bore's exit cut (LD-A38.9 (T-ii): LD-A26 item 1's "cuts >= 1 s apart").
        const boreCut = boreAt !== null && (inBore || currentPost?.bore === true || boreExit);

        const held = currentPost;
        if (mode === 'heli' && held !== gapHeli) {
            // LD-A106: the forced heli, on the orbit that follows the car, until the next setCamera.
            cutTo(aheadHeli());
        }
        // TVD-3 L2: the low shot ends with one cut to the heli L2_PASS m before its lens (a range's fixed camera too
        // must not wait behind a low lens through the pass); a range's state change re-picks, MIN_CUT_GAP s after
        // the last cut at the earliest.
        const passing = PHONE_LENS === 'pass' && lowPower && held !== null && shotLens === 'low' && aheadMeters(held, carIndex) <= L2_PASS;
        const switching = repick && held !== null && effectTime[0] - effectTime[2] >= MIN_CUT_GAP - 1e-9;
        // GAP_HOLD less 1e-9 s: the clock is summed frame times, so an exact 2 s read 2 ± 1e-15 (LD-A4's last bit).
        if (mode === 'tv' && (held === null || passing || switching || (held === gapHeli ? effectTime[0] - effectTime[1] >= GAP_HOLD - 1e-9 : dropped(held, carIndex)))) {
            let next = passing ? passHeliFor(held) : choosePost(carIndex, still);
            if (!passing && PHONE_LENS === 'pass' && lowPower && !still && next.type === 'low' && !lowFits(next, carIndex, held !== null)) {
                // TVD-3 L2: the low lens does not open here; the following heli films the slot.
                next = passHeliFor(next);
            }
            // choosePost never returns a post the rules drop, so next === held is the gap heli held on: no cut
            // (or, fixed cameras, the one on screen kept until the next comes in reach; past a PHONE_STILL range's
            // end, the post of its fixed camera, which the lens change below cuts away).
            if (!still && held !== null && (carCam !== null ? next.type === 'tcam' : (calm || lowPower) && shotLens === 'heli' && lensOf(next) === 'heli')) {
                // Flicker-safe or the phone path: the one heli films the next slot too, no cut. Nor where two car slots
                // meet (none do since LD-A136): the picture on the car goes on, and a cut would snap the exposure inside it.
                currentPost = next;
                effectTime[1] = effectTime[0];
            } else if (
                (next !== held || (still && shotLens !== 'still' && stillCamera(next)) || (!still && shotLens === 'still')) &&
                !(still && held !== null && held !== gapHeli && !stillSees(next, carIndex)) &&
                !((phoneStill || (!calm && shotLens === 'still') || boreCut) && !passing && held !== null && effectTime[0] - effectTime[2] < MIN_CUT_GAP - 1e-9)
            ) {
                // TVD-3 F6 (STILL_SIGHT): a fixed camera that does not see the car yet is not cut to; the one on
                // screen holds (its frame may be empty) and the next frame asks again. TVD-3 PHONE_STILL: entering a
                // range, the post the heli films may be the fixed camera picked: it is cut to as one; leaving it, the
                // range's fixed camera is cut away even where the director picks its post (the lens changes); and in
                // a range, or with its fixed camera still on screen past the end, no cut comes within MIN_CUT_GAP s of
                // the last cut or the wrap, by any rule that asks for one, but L2's pass cut (the low lens never films
                // the pass).
                cutTo(next);
            }
            // TVD-3: a range's re-pick is done once the shot on screen is the mode's own (in a range a fixed camera,
            // or the gap heli on a lap without one; outside it anything); until then every frame asks again.
            if (repick && (!still || currentPost === gapHeli || (shotLens === 'still' && (currentPost?.bore === true) === inBore))) {
                // TVD-3c T1: with a bore camera on screen exactly while the car is in the bore's metres.
                repick = false;
            }
        }
        const post = currentPost;
        if (stripHold && !calm && lensOf(post) === 'heli' && effectTime[0] - effectTime[2] >= HELI_HOLD - 1e-9) {
            // tvd-6h: Las Vegas's heli re-cuts after HELI_HOLD s and opens its orbit again.
            cutTo(post);
            view[HELI_ANGLE] = 0;
        }
        if (carCam !== null) {
            carShot(dt);
            return;
        }
        leaveCar();
        // The lens the shot was cut with (cutTo): a range's state change never turns the camera on screen into
        // another lens without a cut (TVD-3); the same value as the slot's lens whenever no range is involved.
        const type = shotLens;
        if (TOGGLE_STILL && type === 'still') {
            stillShot(post, dt);
            return;
        }
        // The car's forward axis (its right axis is (fz, −fx)), for the heli's orbit and the look point.
        const fx = Math.sin(car.heading);
        const fz = Math.cos(car.heading);

        // ── Позиция на камерата ─────────────────────────────────────────
        let useReal = false;
        if (type === 'heli') {
            view[HELI_ANGLE] += dt * HELI_RATE;
            // Flicker-safe and the phone path: never the scenery's helicopter (a jump), and an orbit on a
            // fixed bearing instead of the car's heading (no swing round the car in a hairpin). A car slot of
            // CAR_SLOT_HELI films from the orbit too: the heli that follows the car (shot.follow).
            if (helicopter !== null && mode === 'tv' && !calm && !lowPower && !(carSlotHeli && post.type === 'tcam')) {
                helicopter.getWorldPosition(scratch);
                useReal = scratch.distanceTo(carPos) < HELI_REAL_RANGE;
            }
            if (useReal) {
                camPos.copy(scratch);
            } else {
                const cos = Math.cos(view[HELI_ANGLE]);
                const sin = Math.sin(view[HELI_ANGLE]);
                // (−fwd·heliBack) завъртяно около Y с the orbit angle, HELI_UP нагоре; flicker-safe and the phone
                // path take +z for fwd, a fixed bearing.
                const ox = -(calm || lowPower ? 0 : fx) * heliBack;
                const oz = -(calm || lowPower ? 1 : fz) * heliBack;
                camPos.set(car.x + ox * cos + oz * sin, car.y + HELI_UP, car.z - ox * sin + oz * cos);
            }
        } else {
            camPos.set(post.x, post.y, post.z);
        }

        // ── Точката на погледа: колата + водене по скоростта ────────────
        const vx = fx * car.vForward + fz * car.vLateral;
        const vz = fz * car.vForward - fx * car.vLateral;
        // The target leads by SPRING_LAG more than the look point should (see SPRING_LAG). The low
        // lens too since it zooms (step 6 r2): it framed 6 m ahead of the car for its wide whip.
        const lead = LOOK_LEAD + SPRING_LAG;
        target.set(car.x + vx * lead, car.y + 0.6, car.z + vz * lead);

        if (justCut) {
            // The spring's steady state: moving with the car, SPRING_LAG behind the target.
            lookVel.set(vx, 0, vz);
            lookPos.set(target.x - vx * SPRING_LAG, target.y, target.z - vz * SPRING_LAG);
            justCut = false;
        } else {
            // Критично демпфирана пружина, полу-имплицитен Ойлер (стабилна
            // при ω·h < 2), in steps of at most 1/30 s over the whole frame.
            // A single step clamped to 1/30 s under-integrated every slower
            // frame (a weak device below 30 fps, the 10 Hz capture): at 10 fps
            // the look point trailed the car by a whole second (step 6).
            // W3a LD-A4: a 1/30 s frame is one step. dt is a difference of two
            // rAF timestamps, so at 30 fps dt × 30 read 1 ± a few 1e-16 with the
            // clock's absolute value (on the lab, the page's start time) and
            // ceil took 2 on random frames: the aim moved by ~0.01°, which under
            // the long lens split the Monaco phone TV reads at 30 fps.
            const steps = Math.min(Math.ceil(dt * SPRING_RATE - 1e-9), SPRING_STEPS);
            const h = steps > 0 ? dt / steps : 0;
            const w2 = SPRING_OMEGA * SPRING_OMEGA;
            const damp = 2 * SPRING_OMEGA;
            for (let k = 0; k < steps; k++) {
                lookVel.x += (w2 * (target.x - lookPos.x) - damp * lookVel.x) * h;
                lookVel.y += (w2 * (target.y - lookPos.y) - damp * lookVel.y) * h;
                lookVel.z += (w2 * (target.z - lookPos.z) - damp * lookVel.z) * h;
                lookPos.addScaledVector(lookVel, h);
            }
        }

        // Ръчен шум на оператора — в метри при колата, скалиран с
        // разстоянието, за да се чете и през дългия обектив.
        const dist = camPos.distanceTo(carPos);
        const noiseScale = type === 'low' ? 0.35 : clamp(dist / 60, 0.5, 3);
        const te = effectTime[0];
        camera.position.copy(camPos);
        camera.up.copy(UP);
        camera.lookAt(
            lookPos.x + 0.1 * Math.sin(te * 0.7) * noiseScale,
            lookPos.y + (0.15 * Math.sin(te * 0.9) + 0.08 * Math.sin(te * 2.3)) * noiseScale,
            lookPos.z + 0.1 * Math.cos(te * 0.7) * noiseScale
        );

        // ── Зуум: постоянен размер на колата в кадъра ───────────────────
        // The low lens too, LOW_FOV_MIN to its wide LOW_FOV: at a fixed 65° the
        // car picked 110–170 m out opened the shot under 4 px tall (step 6).
        const framing = 2 * Math.atan(FRAME_METERS / Math.max(dist, 1)) * DEG;
        const fovTarget =
            type === 'heli'
                ? clamp(framing, useReal ? ZOOM_MIN : HELI_FOV_MIN, HELI_FOV_MAX)
                : type === 'low'
                    ? clamp(framing, LOW_FOV_MIN, LOW_FOV)
                    : clamp(framing, ZOOM_MIN, ZOOM_MAX);
        view[ZOOM] += (fovTarget - view[ZOOM]) * (1 - Math.exp(-ZOOM_DAMPING * dt));
        applyFov();

        shot.type = type === 'heli' || type === 'low' ? type : 'tv';
        // W3a TVD-2 (hunk 4's key): the orbit rides with the car, so the road under it travels at the car's
        // speed; the scenery's helicopter does not (TV_GUARD.follow: FOLLOW_ALL, else the calm and phone heli).
        shot.follow = type === 'heli' && !useReal && (FOLLOW_ALL || calm || lowPowerDevice);
        camera.updateMatrixWorld();
        finishShot(dt);
    }

    /**
     * tvd-6c: a fixed camera at its post, aimed at the road STILL_AIM m before
     * its row (stillAim, set at the cut) with STILL_FOV: no pan, no zoom, no
     * operator noise, no follow; the car crosses the frame.
     *
     * @param {TvPost} post
     * @param {number} dt
     */
    function stillShot(post, dt) {
        camera.position.set(post.x, post.y, post.z);
        camera.up.copy(UP);
        camera.lookAt(stillAim);
        view[ZOOM] = post.until === undefined ? STILL_FOV : post.fov;
        applyFov();
        shot.type = 'tv';
        shot.follow = false;
        camera.updateMatrixWorld();
        finishShot(dt);
    }

    /**
     * A shot from the camera on the car (carCam, decided at the cut): the
     * anchor through the body's world matrix, looking along its axis, up =
     * the body's Y (the shot rolls with the car), CAR_NEAR, and the anchor's
     * horizontal FOV as a vertical one (errata E33), clamped.
     *
     * @param {number} dt
     */
    function carShot(dt) {
        const body = rig.body;
        body.updateWorldMatrix(true, false);
        const m = body.matrixWorld;
        const p = carCam.position;
        const d = carCam.direction;
        const isPod = carCam === podCam;
        camPos.set(p[0], p[1], p[2]).applyMatrix4(m);
        target.set(p[0] + d[0], p[1] + d[1], p[2] + d[2]).applyMatrix4(m);
        const e = m.elements;
        camera.position.copy(camPos);
        camera.up.set(e[4], e[5], e[6]).normalize();
        camera.lookAt(target);
        const fov = clamp(
            2 * Math.atan(Math.tan(carCam.fovDeg / DEG / 2) / (camera.aspect || 16 / 9)) * DEG,
            CAR_FOV_MIN,
            CAR_FOV_MAX
        );
        api.onCar = true;
        if (camera.fov !== fov || camera.near !== CAR_NEAR) {
            camera.fov = fov;
            camera.near = CAR_NEAR;
            camera.updateProjectionMatrix();
        }
        shot.type = isPod ? 'pod' : 'tcam';
        shot.follow = false;
        camera.updateMatrixWorld();
        finishShot(dt);
    }

    /**
     * Parc fermé: бавна орбита около спрялата кола (краят на реплея без цикъл).
     *
     * @param {number} dt
     */
    function parcFerme(dt) {
        // Off the car the halt is a cut: open at the parc's own FOV rather than
        // the car post's long-lens seed (cutTo), which a car shot never eases.
        if (api.onCar) {
            view[ZOOM] = PARC_FOV;
        }
        leaveCar();
        view[PARC_ANGLE] += dt * PARC_RATE;
        carPos.set(car.x, car.y + 0.5, car.z);
        camPos.set(
            car.x + Math.sin(view[PARC_ANGLE]) * PARC_RADIUS,
            car.y + PARC_HEIGHT,
            car.z + Math.cos(view[PARC_ANGLE]) * PARC_RADIUS
        );
        camera.position.copy(camPos);
        camera.up.copy(UP);
        camera.lookAt(carPos);
        view[ZOOM] += (PARC_FOV - view[ZOOM]) * (1 - Math.exp(-ZOOM_DAMPING * dt));
        applyFov();
        shot.type = 'parc';
        shot.follow = false;
        camera.updateMatrixWorld();
        finishShot(dt);
    }

    /**
     * The parc-fermé still's pose (W4.11; TvDirector.parcFermePose): the car's three-quarter from the first of
     * PARC_POSE_ANGLES that is between the walls, PARC_RADIUS m out and PARC_HEIGHT up, looking at it, PARC_FOV across
     * the frame's width (on the orbit's short axis 40° framed the car at 37 % of a 1200×630 width, under W4.11/W4.12's
     * 40 %). Around the rig, not the replay's car: the share cards ask under the result, where no replay runs (E-4).
     *
     * @param {THREE.PerspectiveCamera} still
     * @param {number} aspect
     * @returns {boolean}
     */
    function parcFermePose(still, aspect) {
        if (rig === null) {
            return false;
        }
        const { x, y, z } = rig.root.position;
        const row = nearestRow(x, z, 0, count);
        const lens = PARC_POSE_ANGLES
            .map((off) => rig.root.rotation.y + off)
            .map((angle) => [x + Math.sin(angle) * PARC_RADIUS, z + Math.cos(angle) * PARC_RADIUS])
            .find(([lensX, lensZ]) => betweenWalls(lensX, lensZ, row));
        if (lens === undefined) {
            return false;
        }
        still.position.set(lens[0], y + PARC_HEIGHT, lens[1]);
        // A camera looks down its −z: Matrix4.lookAt(eye, target, up), as Object3D.lookAt builds it for one, with the
        // world up whatever the still camera's own `up`; nothing of the director's own is written.
        const look = new THREE.Matrix4().lookAt(still.position, new THREE.Vector3(x, y + 0.5, z), UP);
        still.quaternion.setFromRotationMatrix(look);
        still.fov = 2 * Math.atan(Math.tan(PARC_FOV / DEG / 2) / aspect) * DEG;
        still.updateProjectionMatrix();
        still.updateMatrixWorld();
        return true;
    }

    /**
     * @param {number} x
     * @param {number} z
     * @param {number} from Centreline rows, any integers (wrapped)
     * @param {number} to
     * @returns {number} The row of [from, to) nearest to the point
     */
    function nearestRow(x, z, from, to) {
        let nearest = 0;
        let least = Infinity;
        for (let k = from; k < to; k++) {
            const i = ((k % count) + count) % count;
            const distance = planar(x - track.xs[i], z - track.zs[i]);
            if (distance < least) {
                least = distance;
                nearest = i;
            }
        }
        return nearest;
    }

    /**
     * Whether a lens at x, z stands between the walls that hold the cars (track.js), PARC_POSE_MARGIN m off them.
     *
     * @param {number} x
     * @param {number} z
     * @param {number} row The car's own row: only the rows beside it count, not another stretch that runs close by
     * @returns {boolean}
     */
    function betweenWalls(x, z, row) {
        const i = nearestRow(x, z, row - 5, row + 6);
        const lateral = (x - track.xs[i]) * track.nx[i] + (z - track.zs[i]) * track.nz[i];
        return lateral < track.wallRight[i] - PARC_POSE_MARGIN && -lateral < track.wallLeft[i] - PARC_POSE_MARGIN;
    }

    /**
     * The shot's common fields: distance, closing speed and pan for the
     * broadcast sound. The microphone is the camera, placed for this frame:
     * read from camera.position, not passed as doubles (a call boxes each one).
     *
     * @param {number} dt
     */
    function finishShot(dt) {
        const position = camera.position;
        const distance = planar(car.x - position.x, car.z - position.z);
        // Доплер: радиална скорост от разликата на дистанциите; скок
        // (рязане/сеек) → 0, не „свистене".
        shot.closing =
            distanceValid && dt > 0 && Math.abs(shot.distance - distance) < 15
                ? (shot.distance - distance) / dt
                : 0;
        shot.distance = distance;
        distanceValid = true;
        const e = camera.matrixWorld.elements;
        shot.pan = clamp(((car.x - position.x) * e[0] + (car.z - position.z) * e[2]) / 25, -1, 1);
        shot.fov = camera.fov;
    }

    /**
     * @param {TvPost} post
     */
    function cutTo(post) {
        boreExit = boreAt !== null && currentPost?.bore === true && post.bore !== true;
        currentPost = post;
        justCut = true;
        api.cutSerial++;
        distanceValid = false;
        shot.cuts++;
        effectTime[1] = effectTime[0];
        effectTime[2] = effectTime[0];
        // A car post films from the car or from the heli for its whole hold
        // (never flips mid-shot): the anchors exist, car shots are on, the car is
        // moving, and the circuit is not one of CAR_SLOT_HELI (TVD-2).
        carCam = null;
        const names = CAR_SHOTS[post.type];
        const cams = rig === null ? null : rig.descriptors.cams;
        if (names && carShots && !calm && !lowPower && !carSlotHeli && cams && Math.abs(car.vForward) >= CAR_MIN_SPEED) {
            carCam = cams[names[carTurn[post.type]++ % names.length]] || null;
            if (CAR_LOOKS.on && carCam !== null) {
                const every = Math.max(1, Math.round(POST_SPACING / spacing));
                carCam = lookAt(carCam, Math.round(Math.round(post.i / every) * every * spacing));
            }
        }
        // The shot's lens for its whole hold. A fixed camera needs a placed post; with none on the whole lap the heli
        // films (the gap heli's slot). TVD-3: inside a PHONE_STILL range as under the toggle.
        const stillMode = TOGGLE_STILL && (calm || phoneStill);
        shotLens = stillMode && !stillCamera(post) ? 'heli' : lensOf(post);
        if (stillMode && stillCamera(post)) {
            const j = (((post.i - Math.round(STILL_AIM / spacing)) % count) + count) % count;
            stillAim.set(track.xs[j], track.ys[j] + 0.6, track.zs[j]);
            if (post.until !== undefined) {
                stillAim.set(post.ax, post.ay, post.az);
            }
        }
        if (post.type === 'heli' || (names && carCam === null)) {
            view[HELI_ANGLE] = 0;
        }
        // Дългият обектив стартира тесен и се отваря с приближаването —
        // без „зуум навътре" от широк кадър при всяко рязане. TVD-3 L1: a low slot the phone path films from the
        // heli (PHONE_LENS 'heli') seeds like every heli slot, not with the low lens's 45° (a zoom-in after a seek).
        const d = planar(car.x - post.x, car.z - post.z);
        const framing = 2 * Math.atan(FRAME_METERS / Math.max(d, 1)) * DEG;
        const lowLens = post.type === 'low' && !(lowPower && PHONE_LENS === 'heli');
        view[ZOOM] = lowLens ? clamp(framing, LOW_FOV_MIN, LOW_FOV) : clamp(framing, ZOOM_MIN, ZOOM_MAX);
    }

    /**
     * Метри, с които колата е ОТМИНАЛА поста (0, ако още не го е стигнала).
     *
     * @param {TvPost} post
     * @param {number} carIndex
     * @returns {number}
     */
    function passedBy(post, carIndex) {
        const ahead = aheadMeters(post, carIndex);
        return ahead > length / 2 ? length - ahead : 0;
    }

    /**
     * Метри по трасето от колата НАПРЕД до поста, [0, length).
     *
     * @param {TvPost} post
     * @param {number} carIndex
     * @returns {number}
     */
    function aheadMeters(post, carIndex) {
        return ((((post.i - carIndex) % count) + count) % count) * spacing - car.along;
    }

    /**
     * @param {TvPost} post
     * @param {number} carIndex
     * @returns {boolean} The hold rules drop the post: the car is CUT_AFTER past it, or (a seek, a
     *          teleport, a post gap) more than LOST_DISTANCE from a trackside one
     */
    function dropped(post, carIndex) {
        if (post.until !== undefined) {
            // W7: a fitted camera's stretch ends, a seek left it, or the picture's shape is another (a turned phone, a clip).
            const left = (((post.until - carIndex) % count) + count) % count;
            return left === 0 || left * spacing > FIT.back || post.aspect !== camera.aspect;
        }
        const passed = passedBy(post, carIndex);
        return (passed > CUT_AFTER && !(passed < LATE_HOLD && lateAhead(carIndex))) || (post.type !== 'heli' && farPost(post));
    }

    /**
     * W7: the next slot is one of LATE_AT's and the car is still farther out than its metres.
     *
     * @param {number} carIndex
     * @returns {boolean}
     */
    function lateAhead(carIndex) {
        if (calm || lowPowerDevice || LATE_AT[track.slug] === undefined) {
            return false;
        }
        for (const [post, metres] of lateSlots) {
            if (aheadMeters(post, carIndex) > metres && aheadMeters(post, carIndex) < POST_SPACING + 40) {
                return true;
            }
        }
        return false;
    }

    /**
     * @param {TvPost} post
     * @returns {boolean} More than LOST_DISTANCE from the car
     */
    function farPost(post) {
        return planar(car.x - post.x, car.z - post.z) > LOST_DISTANCE;
    }

    /**
     * Първият пост 110–170 m напред; иначе най-близкият на ≥ 60 m; иначе
     * най-близкият напред изобщо — only among posts the hold rules keep
     * (dropped) and in reach (a heli post too: once chosen it is held until
     * passed, so a far one would hold the heli across half a lap); none (a
     * gap of more than LOST_DISTANCE): the gap heli. `still` (tvd-6c): fixed
     * cameras only (stillCamera), and with none in reach the next one ahead
     * anywhere, which waits for the car (the heli only on a lap with none);
     * whether tvShot cuts to it yet is STILL_SIGHT's (stillSees, TVD-3).
     *
     * @param {number} carIndex
     * @param {boolean} [still]
     * @returns {TvPost}
     */
    function choosePost(carIndex, still = false) {
        if (FIT.on && still && !calm && !inStillRange(car.distance, fitOut)) {
            const fitted = fitPost(carIndex) ?? (currentPost?.until === undefined ? null : currentPost);
            if (fitted !== null) {
                return fitted;
            }
        }
        // TVD-3c: inside the bore's metres the fixed cameras are the bore's own (T1); on STILL_SIGHT_AT's circuits under
        // g1/g2 they are the slots placed on the drawn obstacles (stillPosts); else the posts.
        const list = TOGGLE_STILL && still ? (inBore ? borePosts() : drawnSight ? stillPosts() : ensurePosts()) : ensurePosts();
        let best = null;
        let bestAhead = Infinity;
        let fallback = null;
        let fallbackAhead = Infinity;
        let nearest = null;
        let nearestAhead = Infinity;
        let waiting = null;
        let waitingAhead = Infinity;
        for (const post of list) {
            if (TOGGLE_STILL && still && !stillCamera(post)) {
                continue;
            }
            if (TOGGLE_STILL && still && passedBy(post, carIndex) <= CUT_AFTER) {
                const ahead = aheadMeters(post, carIndex);
                if (ahead < waitingAhead) {
                    waiting = post;
                    waitingAhead = ahead;
                }
            }
            if (passedBy(post, carIndex) > CUT_AFTER || farPost(post)) {
                continue;
            }
            const ahead = aheadMeters(post, carIndex);
            if (ahead > post.reach) {
                continue;
            }
            if (ahead >= PICK_MIN && ahead <= PICK_MAX && ahead < bestAhead) {
                best = post;
                bestAhead = ahead;
            }
            if (ahead >= PICK_FALLBACK_MIN && ahead < fallbackAhead) {
                fallback = post;
                fallbackAhead = ahead;
            }
            if (ahead >= 0 && ahead < nearestAhead) {
                nearest = post;
                nearestAhead = ahead;
            }
        }
        return best ?? fallback ?? nearest ?? (TOGGLE_STILL ? waiting : null) ?? aheadHeli();
    }

    /**
     * The gap heli where a post would stand ahead, so its long-lens seed opens the heli like a heli post's.
     *
     * @returns {TvPost}
     */
    function aheadHeli() {
        gapHeli.x = car.x + Math.sin(car.heading) * PICK_MAX;
        gapHeli.z = car.z + Math.cos(car.heading) * PICK_MAX;
        return gapHeli;
    }

    /**
     * Постовете (веднъж; трасето е константа): на ~180 m, типизирани по
     * цикъла, от вътрешната страна на завоя (на правите — редуване), извън
     * трибуните и пит комплекса.
     *
     * @returns {TvPost[]}
     */
    function ensurePosts() {
        if (posts === null) {
            posts = buildPosts();
        }
        return posts;
    }

    /**
     * ensurePosts' list (TVD-3c: also stillPosts', with `placing` set).
     *
     * @returns {TvPost[]}
     */
    function buildPosts() {
        const every = Math.max(1, Math.round(POST_SPACING / spacing));
        const bounds = options.grandstandBounds ?? [];
        const pit = options.pitRange ?? null;
        const curv = track.raceCurv ?? track.curvature;
        const around = Math.max(1, Math.round(40 / spacing));
        const built = [];
        let cycle = 0;
        let alternate = 1;

        for (let i = 0; i < count; i += every) {
            let mean = 0;
            let bend = 0;
            for (let n = -around; n <= around; n++) {
                const j = (((i + n) % count) + count) % count;
                mean += curv[j];
                bend += track.curvature[j];
            }
            // The racing line's and the centreline's mean (STRAIGHT_CURVATURE: the side rule).
            mean /= 2 * around + 1;
            bend /= 2 * around + 1;
            const straight = Math.abs(bend) < STRAIGHT_CURVATURE;
            if (straight) {
                alternate = -alternate;
            }
            // Кривина + = десен завой, вътрешната страна е по нормалата (+).
            // TVD-3c (LD-A38.8): a pinned slot takes its pinned side; the alternation above goes on regardless.
            const pinned = POST_SIDE_AT[track.slug]?.[i];
            const inside = pinned === 1 || pinned === -1 ? pinned : straight || Math.abs(mean) < STRAIGHT_CURVATURE ? alternate : mean > 0 ? 1 : -1;

            let type = SLOT_TYPE_AT[track.slug]?.[i] ?? SHOT_CYCLE[cycle % SHOT_CYCLE.length];
            // No heli within PLACE.heliGap slots of another: the cycle's heli films from a post.
            const heliNear = built.slice(1 - PLACE.heliGap).some((post) => post.type === 'heli');
            if (type === 'heli' && heliNear) {
                type = 'post';
            }
            // W4.4: a low slot that only the armco empties (a high lens sees over it) films from a post, not the heli.
            const armcoOnly = () => {
                if (type !== 'low' || placing || sightIndex().armco === null) {
                    return false;
                }
                armcoOff = true;
                const open = placePost(i, 'low', inside, bounds, pit) !== null;
                armcoOff = false;
                return open;
            };
            // Every candidate blocked: a car slot at its row all the same (it films
            // from the car; off it, from the heli), the other filmed type next to
            // a heli, a post for a low slot only the armco empties (W4.4), on a
            // street circuit a roof (W4.6; none on ROOF_OUT's), else the heli.
            armcoOff = armcoOut.includes(i);
            raise = POST_UP_AT[track.slug]?.[i] ?? 0;
            const post =
                (type === 'heli' ? null : placePost(i, type, inside, bounds, pit)) ??
                (type === 'tcam' ? makePost(i, type, inside, bounds, pit, undefined, false) ?? makePost(i, type, -inside, bounds, pit, undefined, false) : null) ??
                (heliNear ? placePost(i, type === 'low' ? 'post' : 'low', inside, bounds, pit) : null) ??
                (!heliNear && armcoOnly() ? placePost(i, 'post', inside, bounds, pit) : null) ??
                (streetWalls && !roofOut && type !== 'heli' ? roofPost(i) : null) ??
                makePost(i, 'heli', inside, bounds, pit) ??
                makePost(i, 'heli', -inside, bounds, pit);
            armcoOff = false;
            raise = 0;
            if (post === null) {
                continue;
            }
            const late = LATE_AT[track.slug]?.[i];
            if (late !== undefined && !placing) {
                lateSlots.push([post, late]);
            }
            built.push(post);
            cycle++;
        }

        // Трасе без нито един свободен ред (теоретично) — един пост на старта,
        // за да не остане камерата без позиция.
        if (built.length === 0) {
            built.push(makePost(0, 'post', 1, [], null, undefined, false));
        }

        return built;
    }

    /**
     * The slot's first candidate in PLACE order the rules (line of sight
     * included) keep (module header); a car slot is placed like a post.
     *
     * @param {number} i
     * @param {'post'|'low'|'tcam'} type
     * @param {number} inside
     * @param {Array<{cx: number, cz: number, radius: number}>} bounds
     * @param {{from: number, to: number, sign: number}|null} pit
     * @returns {TvPost|null}
     */
    function placePost(i, type, inside, bounds, pit) {
        for (const metres of PLACE.shifts) {
            const row = (((i + Math.round(metres / spacing)) % count) + count) % count;
            for (const offset of type === 'low' ? [0] : PLACE.laterals) {
                const post = makePost(row, type, inside, bounds, pit, offset) ?? makePost(row, type, -inside, bounds, pit, offset);
                if (post !== null) {
                    return post;
                }
            }
        }
        return null;
    }

    /**
     * @param {number} i
     * @param {'post'|'heli'|'low'|'tcam'} type
     * @param {number} side
     * @param {Array<{cx: number, cz: number, radius: number}>} bounds
     * @param {{from: number, to: number, sign: number}|null} pit
     * @param {number} [offset] A post's lateral offset beyond the road edge (m)
     * @param {boolean} [sight] Test the line of sight (a heli never; a car slot's last resort neither)
     * @returns {TvPost|null}
     */
    function makePost(i, type, side, bounds, pit, offset = PLACE.laterals[0], sight = type !== 'heli') {
        const half = track.halfWidths[i];
        // Ниският кадър е от ВЪНШНАТА страна (колата минава пред обектива
        // с целия си борд); подадената side е вътрешната.
        const lowLateral = streetWalls ? STREET_LOW_LATERAL : LOW_LATERAL;
        const lateral = type === 'low' ? -side * (half + lowLateral) : side * (half + offset);
        const x = track.xs[i] + track.nx[i] * lateral;
        const z = track.zs[i] + track.nz[i] * lateral;
        const roadY = track.ys[i] - lateral * track.bankSlope[i];
        const postSide = lateral > 0 ? 1 : -1;

        if (pit !== null && postSide === pit.sign && rowInRange(i, pit.from, pit.to)) {
            return null;
        }
        for (const b of bounds) {
            // An OSM stand is its ring, in the line of sight: its bounding circle
            // covered 460 m of straight on both sides at the Red Bull Ring.
            if (!b.ring && planar(x - b.cx, z - b.cz) < b.radius + OBSTACLE_MARGIN) {
                return null;
            }
        }

        let y;
        if (type === 'low') {
            // Never under the crown of the road: the road's plane carried out to
            // a banked outside put the lens in the grass of the verge (step 6).
            y = Math.max(roadY, track.ys[i]) + LOW_HEIGHT;
        } else {
            y = roadY + POST_HEIGHT + (streetWalls ? STREET_POST_EXTRA_HEIGHT : 0) + raise;
            if (typeof options.groundHeight === 'function') {
                y = Math.max(y, options.groundHeight(x, z) + 3);
            }
        }
        return postAt(i, type, postSide, x, y, z, sight);
    }

    /**
     * A lens at x, y, z for row i, if its line of sight (`sight`) lets it stand there.
     *
     * @returns {TvPost|null}
     */
    function postAt(i, type, side, x, y, z, sight) {
        // TVD-3c g1/g2: stillPosts' slots are tested on the drawn obstacles (placing).
        if (sight && ((placing ? stillBlocked(i, x, y, z) : sightBlocked(i, x, y, z, type === 'low')) || crowded(x, y, z))) {
            return null;
        }

        return { i, type, side, x, y, z, reach: sight ? (placing ? stillReach(i, x, y, z) : sightReach(i, x, y, z, type === 'low')) : LOST_DISTANCE, clear: sight };
    }

    /**
     * W4.6: a lens ROOF_UP m over the drawn roof of the OSM building nearest row i's centre (ROOF_REACH m at most), at
     * the point of its facade nearest the road, if its line of sight is clear.
     *
     * @param {number} i
     * @returns {TvPost|null}
     */
    function roofPost(i) {
        const index = sightIndex();
        const x0 = track.xs[i];
        const z0 = track.zs[i];
        let roof = null;
        let gap = ROOF_REACH;
        let x = 0;
        let z = 0;
        for (let cx = Math.floor((x0 - ROOF_REACH) / SIGHT.cell); cx <= Math.floor((x0 + ROOF_REACH) / SIGHT.cell); cx++) {
            for (let cz = Math.floor((z0 - ROOF_REACH) / SIGHT.cell); cz <= Math.floor((z0 + ROOF_REACH) / SIGHT.cell); cz++) {
                for (const entry of index.cells.get(cx * 65536 + cz) ?? []) {
                    const ring = entry < 0 && index.rings[-1 - entry].roof !== undefined ? index.rings[-1 - entry].ring : [];
                    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
                        const dx = ring[a][0] - ring[b][0];
                        const dz = ring[a][1] - ring[b][1];
                        const t = clamp(((x0 - ring[b][0]) * dx + (z0 - ring[b][1]) * dz) / (dx * dx + dz * dz || 1), 0, 1);
                        const d = planar(ring[b][0] + dx * t - x0, ring[b][1] + dz * t - z0);
                        if (d < gap) {
                            gap = d;
                            roof = index.rings[-1 - entry].roof;
                            x = ring[b][0] + dx * t;
                            z = ring[b][1] + dz * t;
                        }
                    }
                }
            }
        }
        return roof === null ? null : postAt(i, 'post', (x - x0) * track.nx[i] + (z - z0) * track.nz[i] > 0 ? 1 : -1, x, roof + ROOF_UP, z, true);
    }

    /**
     * The line-of-sight index (SIGHT; once, with the posts): crowns and
     * buildings by SIGHT.cell cell. Empty without `obstacles`.
     *
     * @returns {{cells: Map<number, number[]>, discs: number[], rings: Array<{ring: number[][], top: number}>}}
     */
    function sightIndex() {
        if (sight !== null) {
            return sight;
        }
        sight = { cells: new Map(), discs: [], rings: [], armco: null, tops: new Map() };
        const { cells, discs, rings } = sight;
        const add = (x0, z0, x1, z1, entry) => {
            for (let cx = Math.floor(x0 / SIGHT.cell); cx <= Math.floor(x1 / SIGHT.cell); cx++) {
                for (let cz = Math.floor(z0 / SIGHT.cell); cz <= Math.floor(z1 / SIGHT.cell); cz++) {
                    const key = cx * 65536 + cz;
                    let list = cells.get(key);
                    if (!list) {
                        list = [];
                        cells.set(key, list);
                    }
                    list.push(entry);
                }
            }
        };
        // A ring up to `top` (m), or `rise` over the ground at its middle; its cells reach `grow` m further.
        const addRing = (ring, top, rise, grow = 0) => {
            let x0 = Infinity;
            let z0 = Infinity;
            let x1 = -Infinity;
            let z1 = -Infinity;
            for (const [x, z] of ring) {
                x0 = Math.min(x0, x);
                z0 = Math.min(z0, z);
                x1 = Math.max(x1, x);
                z1 = Math.max(z1, z);
            }
            add(x0 - grow, z0 - grow, x1 + grow, z1 + grow, -1 - rings.length);
            const entry = { ring, top: top ?? (options.groundHeight?.((x0 + x1) / 2, (z0 + z1) / 2) ?? 0) + rise, stand: top !== null };
            rings.push(entry);
            return entry;
        };
        for (const b of options.grandstandBounds ?? []) {
            if (b.ring) {
                // Grown by PLACE.standClear in the cells: crowded() reads the lens's own cell only.
                addRing(b.ring, b.top, 0, PLACE.standClear);
            }
        }
        const m = new THREE.Matrix4();
        const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
        options.obstacles?.traverse((o) => {
            if (o.isMesh && o.parent?.name === 'scenery') {
                const { index: order, attributes } = o.geometry;
                const all = order ? order.count : attributes.position.count;
                o.updateWorldMatrix(true, false);
                for (let k = 0; k + 2 < all; k += 3) {
                    corners.forEach((p, c) => p.fromBufferAttribute(attributes.position, order ? order.getX(k + c) : k + c).applyMatrix4(o.matrixWorld));
                    const [a, b, c] = corners;
                    const parts = Math.min(64, Math.ceil(Math.max(planar(a.x - b.x, a.z - b.z), planar(b.x - c.x, b.z - c.z), planar(c.x - a.x, c.z - a.z)) / SCENERY_STEP) || 1);
                    for (let u = 0; u <= parts; u++) {
                        for (let v = 0; u + v <= parts; v++) {
                            const w = parts - u - v;
                            const y = (a.y * u + b.y * v + c.y * w) / parts;
                            const key = Math.floor((a.x * u + b.x * v + c.x * w) / parts / SCENERY_STEP) * 65536 + Math.floor((a.z * u + b.z * v + c.z * w) / parts / SCENERY_STEP);
                            const span = sight.tops.get(key);
                            if (span) {
                                span[0] = Math.min(span[0], y);
                                span[1] = Math.max(span[1], y);
                            } else {
                                sight.tops.set(key, [y, y, true]);
                            }
                        }
                    }
                }
            }
            // The near forest's trees (not the far billboards, beyond any post's sight line).
            if (o.isInstancedMesh && o.name.startsWith('forest-') && o.name !== 'forest-billboards') {
                o.updateWorldMatrix(true, false);
                o.geometry.computeBoundingBox();
                const b = o.geometry.boundingBox;
                const r = Math.max(-b.min.x, b.max.x, -b.min.z, b.max.z);
                // Every tree the chunk holds, not only the ones it draws now: the foliage guard's toggle
                // and tier R hide a band through `count` (vegetation.js flickerGuard), and the posts must
                // not depend on that state at the moment this index is built.
                const trees = o.userData.flickerGuard?.full ?? o.count;
                for (let n = 0; n < trees; n++) {
                    o.getMatrixAt(n, m);
                    m.premultiply(o.matrixWorld);
                    const e = m.elements;
                    const radius = r * Math.hypot(e[0], e[1], e[2]);
                    const height = b.max.y * Math.hypot(e[4], e[5], e[6]);
                    add(e[12] - radius, e[14] - radius, e[12] + radius, e[14] + radius, discs.length / 5);
                    discs.push(e[12], e[14], radius, e[13] + 0.25 * height, e[13] + height);
                }
            } else if (o.userData.sight) {
                const { rings: list, height, slabs, tops } = o.userData.sight;
                list.forEach((ring, r) => {
                    if (slabs) {
                        // W4.4, TVS-GEO's structure tag: a solid to its exact height over the ground at its middle, a
                        // deck only between its slabs' world y (the view under it stays clear).
                        addRing(ring, null, height).slabs = slabs.length > 0 ? slabs : null;
                        return;
                    }
                    // An OSM building (mesh.js): `tops` holds the roof it is drawn to, world metres (step 7 W6). A tag without
                    // it: to 0.75 of its height; `roof` is the top W3's buildFacades drew (ring r: from the ground at its
                    // centroid − 0.4 m, height × (0.75 + 0.6 × its hash)), for drawnIndex and W4.6.
                    let cx = 0;
                    let cz = 0;
                    for (const [px, pz] of ring) {
                        cx += px;
                        cz += pz;
                    }
                    const hash = Math.sin((r * 7 + 1) * 12.9898) * 43758.5453;
                    const entry = addRing(ring, null, 0.75 * height);
                    entry.roof = tops?.[r] ?? (options.groundHeight?.(cx / ring.length, cz / ring.length) ?? 0) - 0.4 + height * (0.75 + (hash - Math.floor(hash)) * 0.6);
                    entry.top = tops?.[r] ?? entry.top;
                });
            }
            // W4.4: the armco's top at each row's sim wall line (TVS-GEO's sightTags.js), on the group its tags hang on.
            if (o.userData.barrierTopY) {
                sight.armco = o.userData.barrierTopY;
            }
        });
        for (const [key, span] of sight.tops) {
            const z = ((key % 65536) + 98304) % 65536 - 32768;
            const x = (key - z) / 65536;
            span[2] = span[0] < (options.groundHeight?.((x + 0.5) * SCENERY_STEP, (z + 0.5) * SCENERY_STEP) ?? 0) + SCENERY_HANG;
        }
        for (const [key, span] of sight.tops) {
            const beside = [-65537, -65536, -65535, -1, 1, 65535, 65536, 65537].filter((step) => sight.tops.get(key + step)?.[2]).length;
            // Read as solid by its neighbours above, so the answer waits in its own cell until every square has one.
            span[3] = span[2] && beside > 1;
        }
        return sight;
    }

    /**
     * @returns {boolean} The point stands in a crown or a building
     */
    function obstructed(index, x, y, z) {
        const span = index.tops.get(Math.floor(x / SCENERY_STEP) * 65536 + Math.floor(z / SCENERY_STEP));
        if (span && y < span[1] && (span[3] || (y > span[0] && !span[2]))) {
            return true;
        }
        const list = index.cells.get(Math.floor(x / SIGHT.cell) * 65536 + Math.floor(z / SIGHT.cell));
        for (let k = 0; list && k < list.length; k++) {
            const entry = list[k];
            if (entry >= 0) {
                const d = index.discs;
                const at = entry * 5;
                if (y > d[at + 3] && y < d[at + 4] && planar(x - d[at], z - d[at + 1]) < d[at + 2]) {
                    return true;
                }
            } else {
                const { ring, top, slabs } = index.rings[-1 - entry];
                // W4.4: a deck's ring holds only between its slabs.
                let within = !slabs && y < top;
                for (let s = 0; slabs && s < slabs.length; s++) {
                    within ||= y >= slabs[s].y0 && y <= slabs[s].y1;
                }
                // Even-odd crossings of a ray along +x.
                let inside = false;
                for (let a = 0, b = ring.length - 1; within && a < ring.length; b = a++) {
                    if ((ring[a][1] > z) !== (ring[b][1] > z) && x < ring[a][0] + ((z - ring[a][1]) * (ring[b][0] - ring[a][0])) / (ring[b][1] - ring[a][1])) {
                        inside = !inside;
                    }
                }
                if (inside) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * The lens within PLACE.standClear of a stand's wall that stands above it
     * (step 6 r2: a stand's bounding circle kept posts clear of it; its ring
     * alone let a post stand 3 m from the wall, which filled the frame).
     *
     * @returns {boolean}
     */
    function crowded(x, y, z) {
        const index = sightIndex();
        const list = index.cells.get(Math.floor(x / SIGHT.cell) * 65536 + Math.floor(z / SIGHT.cell));
        for (let k = 0; list && k < list.length; k++) {
            const entry = list[k];
            const stand = entry < 0 ? index.rings[-1 - entry] : null;
            if (stand?.stand && stand.top > y - 2) {
                const ring = stand.ring;
                for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
                    const dx = ring[a][0] - ring[b][0];
                    const dz = ring[a][1] - ring[b][1];
                    const t = clamp(((x - ring[b][0]) * dx + (z - ring[b][1]) * dz) / (dx * dx + dz * dz || 1), 0, 1);
                    if (planar(x - ring[b][0] - dx * t, z - ring[b][1] - dz * t) < PLACE.standClear) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /**
     * W4.4: nothing a line of sight can meet (no crown, building or structure, no armco).
     *
     * @returns {boolean}
     */
    function sightless(index) {
        return index.cells.size === 0 && index.armco === null && index.tops.size === 0;
    }

    /**
     * Line of sight (SIGHT): the lens in a crown or a building, or more than
     * one of the road rows it films seen through one. Placement only.
     *
     * @param {boolean} [low] A low lens (W4.4: the armco hides its rows)
     * @returns {boolean}
     */
    function sightBlocked(i, x, y, z, low = false) {
        const index = sightIndex();
        if (sightless(index)) {
            return false;
        }
        if (obstructed(index, x, y, z)) {
            return true;
        }
        let blocked = 0;
        for (const metres of SIGHT.rows) {
            if (rowHidden(index, i, i + Math.round(metres / spacing), x, y, z, false, low)) {
                blocked++;
            }
        }
        return blocked > 0;
    }

    /**
     * SIGHT.reach: how far ahead of the car the post may be picked.
     *
     * @param {boolean} [low] A low lens
     * @returns {number} Metres along the track
     */
    function sightReach(i, x, y, z, low = false) {
        const index = sightIndex();
        let reach = PICK_MAX;
        for (const metres of SIGHT.reach) {
            if (!sightless(index) && rowHidden(index, i, i + Math.round(metres / spacing), x, y, z, false, low)) {
                return reach;
            }
            reach = -metres;
        }
        return LOST_DISTANCE;
    }

    /**
     * @param {number} i The lens's row
     * @param {number} row A centreline row, any integer (wrapped)
     * @param {boolean} [ground] Only the ground and the road's crest hide the row (TVD-3 L2's test), no crown or building
     * @param {boolean} [low] A low lens: W4.4's armco hides the row too (not for a high lens: its line meets the armco
     *        only next to the road, where the walk's interpolated row misreads a curve)
     * @returns {boolean} The lens at x, y, z sees that row through a crown, a building, the ground or a
     *          crest of the road between the two rows (W4.4: a structure, the armco)
     */
    function rowHidden(index, i, row, x, y, z, ground = false, low = false) {
        const j = ((row % count) + count) % count;
        const tx = track.xs[j];
        const ty = track.ys[j] + 0.8;
        const tz = track.zs[j];
        const length = planar(tx - x, tz - z);
        const armco = low && !ground && !armcoOff ? index.armco : null;
        for (let along = SIGHT.step; along < length - SIGHT.end; along += SIGHT.step) {
            const t = along / length;
            const px = x + (tx - x) * t;
            const py = y + (ty - y) * t;
            const pz = z + (tz - z) * t;
            // A hill or a crest of the road between the rows hides it too.
            const r = (((i + Math.round((row - i) * t)) % count) + count) % count;
            if ((!ground && obstructed(index, px, py, pz)) || options.groundHeight?.(px, pz) > py || track.ys[r] > py) {
                return true;
            }
            if (armco) {
                // W4.4: past a wall line (track.js), under the armco's top there: the line crosses the barrier below it.
                const lateral = (px - track.xs[r]) * track.nx[r] + (pz - track.zs[r]) * track.nz[r];
                if ((lateral > 0 ? lateral > track.wallRight[r] : -lateral > track.wallLeft[r]) && py < armco[r * 2 + (lateral > 0 ? 1 : 0)]) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * @param {number} i
     * @param {number} from Може да е отрицателен (редове преди 0)
     * @param {number} to
     * @returns {boolean}
     */
    function rowInRange(i, from, to) {
        const wrapped = i > count / 2 ? i - count : i;
        return (wrapped >= from && wrapped <= to) || (i >= from && i <= to);
    }

    /**
     * Вертикален FOV така, че `fov` да важи за КЪСАТА ос на екрана: на
     * портретен телефон дългият обектив рамкира колата по ширина, не става
     * 7° иглен отвор.
     *
     * @param {number} fov Градуси
     */
    function applyFov() {
        const fov = view[ZOOM];
        const aspect = camera.aspect || 16 / 9;
        const fovV = aspect >= 1 ? fov : 2 * Math.atan(Math.tan((fov / DEG) / 2) / aspect) * DEG;
        if (Math.abs(camera.fov - fovV) > 0.05) {
            camera.fov = fovV;
            camera.updateProjectionMatrix();
        }
    }

    function dispose() {
        stop();
        posts = null;
        sight = null;
    }

    return api;
}

/**
 * Planar length of (dx, dz). Not Math.hypot: that builtin boxes its
 * arguments on every call, this inlines and allocates nothing.
 *
 * @param {number} dx
 * @param {number} dz
 * @returns {number}
 */
function planar(dx, dz) {
    return Math.sqrt(dx * dx + dz * dz);
}

/**
 * @param {number} v
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
}
