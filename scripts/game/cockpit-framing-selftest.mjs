/**
 * Onboard framing against the real „Падок P26" (public/game-models/padok-car.glb):
 * the eye, the opening, the floor and the framing constants from the car
 * contract; the rig's onboard views (the car's own bead, headrest and
 * controls hidden, the halo column modes, what 'hidden' leaves of the
 * pillar on the nose); the tub hung from the P26 opening
 * (never above the lip, no holes, early-Z mask inside the tub); the side pads
 * beside the helmet (inner faces at |x| 0.136, out of the default frame,
 * their finish) and the bead's crown; the front wheels' steer; the wheel's
 * two framings ('close' exactly as frozen below, 'full' with every lofted
 * grip vertex above its floor); the owner's rule (the whole wheel in frame on
 * every laptop) and the car-presence rule D2 (the nose above the wheel), both
 * from the real geometry; the display's ERS stand-in, also over autopilot
 * laps.
 *   node scripts/game/cockpit-framing-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { driveAutopilot } from '../../resources/js/game/autopilot.js';
import { CHASE_TUNING, onboardVerticalFov } from '../../resources/js/game/camera.js';
import { attachCarTemplate, buildCar, buildGhostRigFromTemplate, buildOpponentRigFromTemplate, updateCarRig } from '../../resources/js/game/car.js';
import { HALO_GHOST_OPACITY, HALO_GHOST_ORDER, HALO_GHOST_PATCH, cockpitPosition } from '../../resources/js/game/carModel.js';
import { WHEEL_TOP_RIM_SLOPE, WHEEL_TOP_SLOPE, createCockpit } from '../../resources/js/game/cockpit.js';
import {
    ERS_ESTIMATE, WHEEL_FRAMINGS, advanceErsEstimate, createErsEstimate, resetErsEstimate,
} from '../../resources/js/game/cockpitShared.js';
import {
    COCKPIT_FLOOR_Y, COCKPIT_OPENING, DESIGN_EYE_BODY, DESIGN_EYE_OFFSET, HALO_COLUMN_MODES, ONBOARD_EYE, ONBOARD_FRAMING,
} from '../../resources/js/game/cockpitFraming.js';
import { PALETTE, createCockpitMaterials } from '../../resources/js/game/cockpitMaterials.js';
import { BODY_TO_COCKPIT, DEPTH_MASK_ORDER, SIDE_PAD, createCockpitShell } from '../../resources/js/game/cockpitShell.js';
import { WHEEL_BODY } from '../../resources/js/game/cockpitWheel.js';
import { HEAD_MOTION_TUNING } from '../../resources/js/game/headMotion.js';
import { hasPatch } from '../../resources/js/game/materialPatch.js';
import { CAR, FIXED_DT } from '../../resources/js/game/physics.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import { loadShippedCarTemplate } from './lib/car-template.mjs';

const SHELL_MESHES = 4;
const SHELL_TRIANGLES = [2500, 1200];
/** The coaming bead is the one part allowed onto the lip: this far outboard, this high. */
const BEAD_REACH = 0.0075;
const BEAD_RISE = 0.0022;
/** Where the pads' faces towards the driver sit (car spec §6.2): |x| in the body frame, and the tolerance. */
const PAD_FACE_X = 0.136;
const PAD_FACE_TOLERANCE = 0.002;
/**
 * The side pads' ceiling at the default FOV: this share of each lower corner
 * (a quadrant of the frame), from the resting onboard eye.
 */
const PAD_CORNER_SHARE = 0.015;
/** Width (px) of the coverage raster for the pads' corner shares. */
const PAD_RASTER_WIDTH = 960;
/**
 * Head motion the tub and mask must survive (m, body frame round the onboard
 * eye): headMotion.js clamps the offset's length to maxOffset, so the ends of
 * each axis of that ball and two diagonals.
 */
const HEAD_REACH = HEAD_MOTION_TUNING.maxOffset;
const HEAD_DIAGONAL = HEAD_REACH / Math.sqrt(3);
const HEAD_MOTION = [
    [0, 0, 0],
    [HEAD_REACH, 0, 0], [-HEAD_REACH, 0, 0],
    [0, HEAD_REACH, 0], [0, -HEAD_REACH, 0],
    [0, 0, HEAD_REACH], [0, 0, -HEAD_REACH],
    [-HEAD_DIAGONAL, -HEAD_DIAGONAL, HEAD_DIAGONAL], [HEAD_DIAGONAL, -HEAD_DIAGONAL, -HEAD_DIAGONAL],
];
/**
 * The onboard view's extremes (camera.js, headMotion.js): the FOV slider's
 * ends and both styles' defaults (broadcast onboardFovH, pilot
 * onboardFovPilot), the vertical cap, look-to-apex yaw plus the head
 * model's own yaw, and the head's pitch and roll budgets.
 */
const VIEW_FOVS = [CHASE_TUNING.onboardFovMin, CHASE_TUNING.onboardFovH, CHASE_TUNING.onboardFovPilot, CHASE_TUNING.onboardFovMax];
const VIEW_FOV_V_MAX = CHASE_TUNING.onboardFovVMax;
const VIEW_YAW = CHASE_TUNING.onboardMaxYaw + HEAD_MOTION_TUNING.maxYaw;
const VIEW_PITCH = HEAD_MOTION_TUNING.maxPitch;
const VIEW_ROLL = HEAD_MOTION_TUNING.maxRoll;
/** camera.js pitches every onboard view this far down, after the head's own turn. */
const VIEW_DOWN = CHASE_TUNING.onboardPitch;
/** [yaw, pitch, roll] (rad): straight ahead, and looking down into either corner. */
const VIEW_TURNS = [[0, -VIEW_DOWN, 0], [VIEW_YAW, -VIEW_PITCH - VIEW_DOWN, VIEW_ROLL], [-VIEW_YAW, -VIEW_PITCH - VIEW_DOWN, -VIEW_ROLL]];
/** The FOV at which 'close' clears its display floor on a 16:9 desktop (the calibration FOV, as in Driver's Eye footage). */
const CALIBRATION_FOV_H = 86;
/**
 * The owner's rule (car spec §5.6, POV.WHEEL_FULL_LAPTOP): in 'full' the
 * whole wheel stays in frame on every laptop, its lowest point at most 97%
 * down, its sides between 1% and 99% across.
 */
const OWNER_RULE = Object.freeze({ bottom: 0.97, left: 0.01, right: 0.99 });
/** The laptop set of the owner's rule and of D2 (window inner sizes). */
const LAPTOPS = [[1440, 900], [1366, 657], [1536, 730], [1920, 1080]];
/**
 * The car-presence rule D2 (car spec §0.2): over the frame's middle fifth
 * (x 40–60%, every whole percent), the nose / chassis / cockpit front's
 * silhouette is at least this far above the wheel and gloves.
 */
const D2_MARGIN_DEG = 0.5;
/**
 * The halo pillar's footprint on the nose (body frame) and the height the
 * nose skin stays under there (its crown is at 0.594). With the column
 * hidden (HALO_COLUMN_MODES 'hidden') the body is all the car draws here, so
 * whatever of it stands above the skin shows at the vanishing point.
 */
const PILLAR_FOOTPRINT = Object.freeze({ halfWidth: 0.03, fromZ: 0.4, toZ: 0.7, skinTop: 0.597 });
/**
 * What the P26 body still carries in that footprint: nothing. Until car
 * wave 5 the halo's front fixing - the plinth boot the pillar grows out of
 * (design halo.plinth_boot) and the position-1 camera pod on its tail - was
 * chassis in the body node, so 'hidden' left a ~3 cm stump with a flat top
 * at the vanishing point (x ±16 mm, z 0.444–0.565, top 0.6255; 391
 * triangles). The wave-5 contract moved both into halo_pillar (errata E35;
 * padok-car.glb after 3181bfb0), so the column hides whole, as on the old car
 * (whose stub and dark tick there were fixed as a defect). null = the guard
 * below wants no body triangle standing above the skin in the footprint and
 * bare, whole nose skin under it; a box here would name a remnant to tolerate.
 */
const HIDDEN_PILLAR_REMNANT = null;
/**
 * The ERS stand-in over real driving: a power track that drains the store
 * and Monaco, whose lap fills it; seconds driven, and the start-up left out
 * of the SOC swing.
 */
const ERS_TRACKS = ['monza', 'monaco'];
const ERS_DRIVE_SECONDS = 150;
const ERS_SETTLE_SECONDS = 60;
/** cockpitDisplay.js's SOC bar (SOC_SEGMENTS, SOC_LOW; not exported): 10 segments, caution ink at 2 or fewer lit. */
const SOC_SEGMENTS = 10;
const SOC_CAUTION_SEGMENTS = 2;

// ── The real P26, textures stripped (no DOM in Node) ─────────────────────
const template = await loadShippedCarTemplate();
const padok = template.padok;
const lod0 = template.geometries.lod0;

// ── The contract's eye, opening, floor and framing ───────────────────────
{
    const near = (a, b) => Math.abs(a - b) < 1e-9;
    const [ex, ey, ez] = padok.eye.design;
    assert.ok(near(DESIGN_EYE_BODY.x, ex) && near(DESIGN_EYE_BODY.y, ey) && near(DESIGN_EYE_BODY.z, ez), 'DESIGN_EYE_BODY is extras.eye.design.');
    assert.deepEqual([DESIGN_EYE_OFFSET.x, DESIGN_EYE_OFFSET.y, DESIGN_EYE_OFFSET.z], [...padok.eye.designEyeOffset], 'DESIGN_EYE_OFFSET is extras.eye.designEyeOffset.');
    const helmet = cockpitPosition(template);
    assert.ok(Math.abs(helmet.x + DESIGN_EYE_OFFSET.x - DESIGN_EYE_BODY.x) < 1e-6
        && Math.abs(helmet.y + DESIGN_EYE_OFFSET.y - DESIGN_EYE_BODY.y) < 1e-6
        && Math.abs(helmet.z + DESIGN_EYE_OFFSET.z - DESIGN_EYE_BODY.z) < 1e-6, 'DESIGN_EYE_BODY is the P26 helmet anchor + offset.');
    assert.deepEqual(COCKPIT_OPENING.map((point) => [...point]), padok.cockpit.opening.map((point) => [...point]), 'COCKPIT_OPENING is extras.cockpit.opening.');
    assert.equal(COCKPIT_FLOOR_Y, padok.cockpit.floorY);
    const { key, constants } = padok.onboard.framing;
    assert.deepEqual({ ...ONBOARD_FRAMING }, { key, ...constants }, 'ONBOARD_FRAMING is extras.onboard.framing.');
    assert.deepEqual({ ...ONBOARD_EYE }, { side: constants.sideMm / 1000, lift: constants.liftMm / 1000, forward: constants.forwardMm / 1000 });
    assert.deepEqual({ ...ONBOARD_EYE }, { side: -0.03, lift: 0.04, forward: -0.02 }, 'R1: the eye 30 mm right, 40 mm up, 20 mm back.');
    assert.ok(Math.abs(CHASE_TUNING.onboardPitch - THREE.MathUtils.degToRad(constants.pitchDeg)) < 1e-12, 'camera.js pitches the view by the framing\'s pitch.');
    assert.ok(Math.abs(Math.atan(-WHEEL_TOP_RIM_SLOPE) - THREE.MathUtils.degToRad(constants.rimDeg)) < 1e-12, 'the rim sight line is the framing\'s');
    assert.ok(Math.abs(Math.atan(-WHEEL_TOP_SLOPE) - THREE.MathUtils.degToRad(constants.closeDeg)) < 1e-12, 'the \'close\' sight line is the framing\'s');
    // The edge runs from aft of the eye (the pads hang beside the helmet) round
    // the front corner to the centreline.
    assert.ok(COCKPIT_OPENING.length >= 25 && COCKPIT_OPENING.every(([x]) => x >= 0), 'Left half, densely sampled.');
    assert.ok(COCKPIT_OPENING[0][2] < DESIGN_EYE_BODY.z - 0.05, 'The opening starts aft of the eye.');
    assert.equal(COCKPIT_OPENING.at(-1)[0], 0, 'and ends on the centreline.');
    assert.ok(COCKPIT_OPENING.every(([, y]) => y > COCKPIT_FLOOR_Y + 0.15), 'The floor lies well under the rim.');
}
const eye = new THREE.Vector3(DESIGN_EYE_BODY.x + ONBOARD_EYE.side, DESIGN_EYE_BODY.y + ONBOARD_EYE.lift, DESIGN_EYE_BODY.z + ONBOARD_EYE.forward);

// ── The opening is the car's own edge ────────────────────────────────────
// Just outboard of every point the body's rim lies at the edge's height (the
// bead the chase view caps it with sits ~1.5 mm proud; aft of the eye the
// headrest's own side pads stand over the climbing edge; onboard both hide);
// just inboard the body falls away into the liner well.
const bodyTriangles = trianglesOf(lod0.body, 0, Infinity);
const wellTriangles = bodyTriangles.filter((t) => Math.abs(t.centroid.x) < 0.4 && t.centroid.z > -0.4 && t.centroid.z < 0.8 && t.centroid.y > 0.25);
for (const [x, y, z] of COCKPIT_OPENING) {
    const outward = x > 0.15 && z < 0.3 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    const outside = castDown(wellTriangles, new THREE.Vector3(x, 0, z).addScaledVector(outward, 0.002));
    assert.ok(outside && Math.abs(outside.point.y - y) < 0.004, `The body's rim just outboard of (${x}, ${z}) is at the edge (${outside ? (outside.point.y - y).toFixed(4) : 'none'}).`);
    const inside = castDown(wellTriangles, new THREE.Vector3(x, 0, z).addScaledVector(outward, -0.008));
    assert.ok(!inside || inside.point.y < y - 0.02, `The body falls away just inboard of (${x}, ${z}).`);
}

// ── The rig's onboard views (K5) on the real template ───────────────────
{
    const player = buildCar();
    attachCarTemplate(player, template);
    const early = buildCar();
    early.setOnboardView(true, 'hidden');
    attachCarTemplate(early, template);
    const noCockpit = buildCar();
    attachCarTemplate(noCockpit, template, { onboardViews: false });

    const meshNamed = (rig, name) => rig.model.getObjectByName(name);
    const hiddenNames = padok.nodes.onboardHidden.map((node) => `car-${node.replace(/_/g, '-')}`);
    assert.deepEqual(hiddenNames, ['car-cockpit-bead', 'car-headrest', 'car-controls'], 'Onboard the car hides its own bead, headrest and controls (E2).');
    const hidden = hiddenNames.map((name) => meshNamed(player, name));
    assert.ok(hidden.every(Boolean), 'The player\'s LOD0 carries every onboard-hidden node.');
    const halo = meshNamed(player, 'car-halo');
    const pillar = meshNamed(player, 'car-halo-pillar');
    const ghost = player.haloGhost;
    assert.ok(halo && pillar && ghost, 'The player has the hoop, the pillar and the pillar\'s translucent twin.');
    assert.equal(player.glbBody, meshNamed(player, 'car-body'), 'camera.js keys its view sync on the LOD0 body.');
    assert.deepEqual(player.parts, { halo, haloPillar: pillar, body: player.glbBody }, 'rig.parts: the meshes the near-field mask draws again.');
    const visibleIn = (mesh) => {
        for (let object = mesh; object; object = object.parent) {
            if (!object.visible) return false;
        }
        return true;
    };
    for (const mode of HALO_COLUMN_MODES) {
        player.setOnboardView(true, mode);
        assert.ok(hidden.every((mesh) => !visibleIn(mesh)), `${mode}: the bead, headrest and controls hide onboard.`);
        assert.ok(visibleIn(halo), `${mode}: the hoop stays.`);
        assert.equal(visibleIn(pillar), mode === 'shown', `${mode}: the pillar is drawn as modelled only in 'shown'.`);
        assert.equal(visibleIn(ghost), mode === 'ghost', `${mode}: the translucent pillar only in 'ghost'.`);
        assert.equal(visibleIn(player.haloPlinth), mode === 'ghost', `${mode}: the pillar node's plinth boot and pod (E35) opaque under the ghost only.`);
    }
    player.setOnboardView(true, 'nonsense');
    assert.ok(visibleIn(pillar) && !visibleIn(ghost), 'Unknown modes fall back to shown.');
    player.setOnboardView(false, 'ghost');
    assert.ok(hidden.every(visibleIn) && visibleIn(pillar) && !visibleIn(ghost), 'The chase view draws the whole car again.');
    assert.ok(hiddenNames.every((name) => !visibleIn(meshNamed(early, name))) && !visibleIn(meshNamed(early, 'car-halo-pillar')),
        'A view asked for before the model arrived applies on attach.');
    assert.ok(early.haloGhost && !visibleIn(early.haloGhost));

    // E35 / E40: the ghost draws the node's pillar shell (its halo-region faces) on the node's own buffers; the plinth
    // boot and the pod stay opaque on their own twin.
    assert.equal(ghost.geometry.getAttribute('position'), pillar.geometry.getAttribute('position'), 'The ghost draws the pillar\'s own buffers.');
    assert.ok(ghost.geometry.index.count + player.haloPlinth.geometry.index.count === pillar.geometry.index.count
        && player.haloPlinth.geometry.index.count > 0, 'The ghost and the plinth twin split the pillar node.');
    assert.equal(ghost.renderOrder, HALO_GHOST_ORDER, 'After world transparents, before the cockpit.');
    assert.ok(ghost.material.transparent && !ghost.material.depthWrite && ghost.material.opacity === HALO_GHOST_OPACITY);
    assert.ok(hasPatch(ghost.material, HALO_GHOST_PATCH));
    assert.equal(ghost.castShadow, false, 'The player casts its shadow from the proxy only.');
    assert.equal(noCockpit.haloGhost, null, 'A player without the cockpit gets no ghost (no extra program to compile).');
    noCockpit.setOnboardView(true, 'ghost');
    assert.ok(visibleIn(meshNamed(noCockpit, 'car-halo-pillar')), 'Without the ghost the pillar stays drawn.');

    // Rivals and the replay ghost have no onboard view.
    const rival = buildOpponentRigFromTemplate(template, padok.regions.rivals[0]);
    const hologram = buildGhostRigFromTemplate(template, 0x66ccff);
    for (const rig of [rival, hologram]) {
        const before = [];
        rig.root.traverse((object) => {
            if (object.isMesh) before.push([object, object.visible]);
        });
        rig.setOnboardView(true, 'hidden');
        assert.ok(before.every(([object, visible]) => object.visible === visible), 'Other cars ignore the onboard view.');
    }

    // Dispose frees the rig's own materials and leaves the template's shared geometry.
    const disposals = new Map();
    const spy = (resource) => {
        disposals.set(resource, 0);
        const own = resource.dispose.bind(resource);
        resource.dispose = () => {
            disposals.set(resource, disposals.get(resource) + 1);
            own();
        };
    };
    const pillarViews = [ghost.geometry, player.haloPlinth.geometry];
    [ghost.material, lod0.body, lod0.halo, lod0.halo_pillar, ...pillarViews, ...hidden.map((mesh) => mesh.geometry)].forEach(spy);
    player.dispose();
    assert.equal(disposals.get(ghost.material), 1, 'The ghost material is the rig\'s own.');
    for (const geometry of [lod0.body, lod0.halo, lod0.halo_pillar, ...pillarViews, ...hidden.map((mesh) => mesh.geometry)]) {
        assert.equal(disposals.get(geometry), 0, `Shared geometry ${geometry.userData.padokNode} survives.`);
    }
    assert.equal(player.haloGhost, null, 'No handle on a disposed ghost.');
    assert.equal(player.parts, null);
    for (const rig of [early, noCockpit, rival, hologram]) rig.dispose();
}

// ── What 'hidden' leaves of the pillar on the nose ───────────────────────
// The rig hides the pillar node (above); the body stays, so its triangles
// standing above the skin inside the footprint are what the player sees.
{
    const { halfWidth, fromZ, toZ, skinTop } = PILLAR_FOOTPRINT;
    const inFootprint = (t) => Math.abs(t.centroid.x) < halfWidth && t.centroid.z > fromZ && t.centroid.z < toZ;
    const standing = bodyTriangles.filter((t) => inFootprint(t) && t.box.max.y > skinTop);
    const remnant = HIDDEN_PILLAR_REMNANT;
    if (remnant === null) {
        assert.equal(standing.length, 0, `'hidden' leaves ${standing.length} body triangles standing on the nose in the pillar's footprint.`);
        // And taking the fixing out of the body opened no hole in the skin under it.
        const nose = bodyTriangles.filter((t) => Math.abs(t.centroid.x) < halfWidth + 0.05 && t.centroid.z > fromZ - 0.05 && t.centroid.z < toZ + 0.05);
        for (let x = -halfWidth / 2; x <= halfWidth / 2 + 1e-9; x += halfWidth / 4) {
            for (let z = fromZ + 0.01; z < toZ; z += 0.01) {
                const skin = castDown(nose, new THREE.Vector3(x, 0, z));
                assert.ok(skin && skin.point.y > skinTop - 0.015 && skin.normal.y > 0.9, `The nose skin is whole under the pillar at (${x.toFixed(3)}, ${z.toFixed(2)}).`);
            }
        }
    } else {
        const box = new THREE.Box3();
        for (const t of standing) box.union(t.box);
        assert.ok(standing.length > 0, 'HIDDEN_PILLAR_REMNANT names a fixing the body no longer carries: set it to null.');
        assert.ok(box.min.x >= -remnant.halfWidth && box.max.x <= remnant.halfWidth && box.min.z >= remnant.fromZ && box.max.z <= remnant.toZ
            && box.max.y <= remnant.top,
        `'hidden' leaves more than the front fixing on the nose: x ${box.min.x.toFixed(4)}..${box.max.x.toFixed(4)}, `
            + `z ${box.min.z.toFixed(4)}..${box.max.z.toFixed(4)}, top ${box.max.y.toFixed(4)}.`);
        // The skin beside the fixing, for the readout's height.
        const crown = castDown(bodyTriangles, new THREE.Vector3(halfWidth + 0.005, 0, (box.min.z + box.max.z) / 2));
        console.log(`  'hidden' leaves the pillar's front fixing on the nose (OPEN, the owner's call): ${standing.length} triangles, `
            + `${((box.max.y - crown.point.y) * 1000).toFixed(0)} mm above the skin, ${(2 * box.max.x * 1000).toFixed(0)} mm wide, `
            + `z ${box.min.z.toFixed(3)}..${box.max.z.toFixed(3)}`);
    }
}

// ── Shell ────────────────────────────────────────────────────────────────
// Whatever the eye sees first along a ray through a shell vertex must be the
// car's liner well: an exterior top (coaming, nose, sidepod) seen from above
// means the vertex would paint over the bodywork. Onboard the car draws its
// body, hoop and mirrors; the bead, headrest and controls hide.
const surroundings = [lod0.body, lod0.halo, lod0.mirror_glass]
    .flatMap((geometry) => trianglesOf(geometry, 0, Infinity))
    .filter((t) => Math.abs(t.centroid.x) < 0.6 && t.centroid.z > -0.4 && t.centroid.z < 1.6 && t.centroid.y > 0.25);
const isExteriorTop = (t) => t.centroid.y > 0.55 && t.normal.y > 0.85;
// The edge as the shell takes it: a centripetal Catmull-Rom through both
// halves of the opening, densely resampled (between two points 34 mm apart
// the edge's arcs leave the chord by up to ~2 mm where it rounds over the
// headrest's ramp).
const edgeLoop = new THREE.CatmullRomCurve3([...COCKPIT_OPENING, ...COCKPIT_OPENING.slice(0, -1).reverse().map(([x, y, z]) => [-x, y, z])]
    .map(([x, y, z]) => new THREE.Vector3(x, y, z)), false, 'centripetal').getSpacedPoints(600);
const groupToBody = new THREE.Matrix4().copy(BODY_TO_COCKPIT).invert();
/** The tub's interior point (cockpitShell TUB_INTERIOR): 12 cm under the design eye, 10 cm ahead. */
const TUB_INTERIOR = new THREE.Vector3(0, DESIGN_EYE_BODY.y - 0.12, DESIGN_EYE_BODY.z + 0.1);
const padReport = [];

for (const lowPower of [false, true]) {
    const label = lowPower ? 'low power' : 'desktop';
    const materials = createCockpitMaterials({ lowPower });
    const shell = createCockpitShell({ lowPower, materials });
    const meshes = [];
    shell.group.traverse((object) => {
        if (object.isGroup) assert.equal(object.renderOrder, 0, 'Groups keep renderOrder 0.');
        if (object.isMesh) meshes.push(object);
    });
    const byName = Object.fromEntries(meshes.map((mesh) => [mesh.name, mesh]));
    assert.equal(meshes.length, SHELL_MESHES);
    const triangles = meshes.reduce((sum, mesh) => sum + (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3, 0);
    assert.ok(triangles <= SHELL_TRIANGLES[lowPower ? 1 : 0], `${label}: ${triangles} shell triangles.`);
    assert.equal(byName['cockpit-carbon-tub'].material, materials.tub());
    assert.equal(byName['cockpit-padded-rim'].material, materials.get('trim'));
    assert.equal(byName['cockpit-side-pads'].material, materials.get('padding'));
    assert.ok(byName['cockpit-carbon-tub'].renderOrder < byName['cockpit-padded-rim'].renderOrder
        && byName['cockpit-padded-rim'].renderOrder < byName['cockpit-side-pads'].renderOrder, 'Tub, then welts and bead, then pads.');
    const mask = shell.depthMask;
    assert.equal(byName['cockpit-depth-mask'], mask);
    assert.equal(mask.renderOrder, DEPTH_MASK_ORDER);
    assert.ok(!mask.material.transparent && mask.material.colorWrite === false && mask.material.depthWrite && mask.material.depthTest,
        'The mask is an opaque depth-only draw.');
    for (const mesh of meshes) {
        if (mesh === mask) continue;
        assert.ok(mesh.geometry.getAttribute('normal'), `${mesh.name} keeps normals for the lighting pass.`);
    }

    // The tub hangs from the edge down to the P26 seat pan; its normals face the driver.
    const tub = byName['cockpit-carbon-tub'].geometry;
    const tubPosition = tub.getAttribute('position');
    const tubNormal = tub.getAttribute('normal');
    const interior = TUB_INTERIOR.clone().applyMatrix4(BODY_TO_COCKPIT);
    let facing = 0;
    let lowest = Infinity;
    for (let i = 0; i < tubPosition.count; i++) {
        const point = new THREE.Vector3().fromBufferAttribute(tubPosition, i);
        if (interior.clone().sub(point).dot(new THREE.Vector3().fromBufferAttribute(tubNormal, i)) > 0) facing++;
        lowest = Math.min(lowest, point.clone().applyMatrix4(groupToBody).y);
    }
    assert.ok(facing / tubPosition.count > 0.95, `${label}: tub normals face the driver.`);
    assert.ok(Math.abs(lowest - COCKPIT_FLOOR_Y) < 0.015, `${label}: the tub's floor is the P26 seat pan (lowest ${lowest.toFixed(4)}, floor ${COCKPIT_FLOOR_Y}).`);

    // The pads are two draws: the laminate faces (side-pads) and, at the end
    // of the rim draw, the covered tops with their seams (userData.padTops).
    const rim = byName['cockpit-padded-rim'].geometry;
    const padFaces = byName['cockpit-side-pads'].geometry;
    const { start: topsStart, count: topsCount } = rim.userData.padTops;
    assert.ok(topsCount > 0 && topsCount % 3 === 0, `${label}: the rim draw carries the pads' tops.`);
    assert.equal(topsStart + topsCount, rim.getAttribute('position').count, `${label}: the tops draw last in the rim, over the bead's inner lip.`);
    const inTops = (vertex) => vertex >= topsStart;
    const rimColour = rim.getAttribute('color');
    const colourAt = (colours, vertex) => new THREE.Color().fromBufferAttribute(colours, vertex);
    const isWelt = (colour) => colour.r > 2 * colour.b;
    const seamColour = new THREE.Color(PALETTE.shell.seam);
    const isSeam = (colour) => Math.abs(colour.r - seamColour.r) < 1e-4 && Math.abs(colour.g - seamColour.g) < 1e-4 && Math.abs(colour.b - seamColour.b) < 1e-4;
    // The cover is the P26 trim's graphite (#24262B) under the contact shade.
    const graphite = new THREE.Color(0x24262b);
    const isGraphite = (colour) => {
        const k = colour.g / graphite.g;
        return k > 0.5 && k < 1.01 && Math.abs(colour.r - k * graphite.r) < 1e-4 && Math.abs(colour.b - k * graphite.b) < 1e-4;
    };

    // Finish: graphite satin tops and a dark seam in the trim draw, a neutral
    // laminate face in the padding draw; every top triangle faces up.
    const faceNormal = (geometry, triangle) => new THREE.Triangle(...[0, 1, 2].map((k) => new THREE.Vector3()
        .fromBufferAttribute(geometry.getAttribute('position'), triangle * 3 + k).applyMatrix4(groupToBody))).getNormal(new THREE.Vector3());
    const smoothNormal = (geometry, triangle) => [0, 1, 2].reduce((sum, k) => sum.add(new THREE.Vector3()
        .fromBufferAttribute(geometry.getAttribute('normal'), triangle * 3 + k).transformDirection(groupToBody)), new THREE.Vector3());
    const topFinishes = { cover: 0, seam: 0 };
    for (let t = topsStart / 3; t < (topsStart + topsCount) / 3; t++) {
        const colour = colourAt(rimColour, t * 3);
        assert.ok(isGraphite(colour) || isSeam(colour), `${label}: pad top triangle ${t} is neither the graphite cover nor the seam.`);
        topFinishes[isSeam(colour) ? 'seam' : 'cover']++;
        const normal = faceNormal(rim, t);
        if (normal.dot(smoothNormal(rim, t)) < 0) normal.negate();
        assert.ok(normal.y > 0.25, `${label}: pad top triangle ${t} faces ${normal.toArray().map((v) => v.toFixed(2))}, not up.`);
    }
    assert.ok(topFinishes.seam > 0 && topFinishes.seam < topFinishes.cover / 2, `${label}: a thin seam along the graphite tops (${topFinishes.seam} / ${topFinishes.cover} triangles).`);
    const faceColour = padFaces.getAttribute('color');
    for (let i = 0; i < faceColour.count; i += 3) {
        const colour = colourAt(faceColour, i);
        assert.ok(!isGraphite(colour) && !isSeam(colour) && Math.max(colour.r, colour.g, colour.b) <= 1.6 * Math.min(colour.r, colour.g, colour.b),
            `${label}: the pads' face is a neutral laminate (vertex ${i}).`);
    }
    const laminate = Math.max(...Array.from({ length: faceColour.count }, (_, i) => luminance(colourAt(faceColour, i))));
    assert.ok(laminate < 0.9 * luminance(new THREE.Color(PALETTE.shell.carbon[0], PALETTE.shell.carbon[1], PALETTE.shell.carbon[2])),
        `${label}: the laminate (${laminate.toFixed(3)}) reads darker than the tub's carbon.`);

    // The pads stand under the edge: never above it, and along their run the
    // top stays within 4 mm of it. Where the edge climbs the headrest's ramp
    // aft of the eye the swept profile leans with it, so the run is checked
    // ahead of the ramp's foot and the end tolerance grows with the ramp.
    const padRise = [];
    const padFace = { min: Infinity, max: -Infinity };
    for (const [geometry, pick] of [[padFaces, () => true], [rim, inTops]]) {
        const position = geometry.getAttribute('position');
        const normal = geometry.getAttribute('normal');
        for (let i = 0; i < position.count; i++) {
            if (!pick(i)) continue;
            const point = new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(groupToBody);
            const rise = point.y - nearestEdge(edgeLoop, point).y;
            assert.ok(rise <= 0.0002, `${label}: pad vertex ${rise.toFixed(4)} m above the edge at z ${point.z.toFixed(3)}.`);
            padRise.push([point.x, point.z, rise]);
            // The face towards the driver (normals at the centreline), behind
            // the nose, which rounds the front end off towards the wall.
            const facingIn = new THREE.Vector3().fromBufferAttribute(normal, i).transformDirection(groupToBody);
            if (geometry === padFaces && -Math.sign(point.x) * facingIn.x > 0.985 && point.z <= SIDE_PAD.toZ - SIDE_PAD.nose) {
                padFace.min = Math.min(padFace.min, Math.abs(point.x));
                padFace.max = Math.max(padFace.max, Math.abs(point.x));
            }
        }
    }
    const zs = padRise.map(([, z]) => z);
    assert.ok(Math.min(...zs) >= SIDE_PAD.fromZ - 0.003 && Math.max(...zs) <= SIDE_PAD.toZ + 0.003,
        `${label}: the pads stay between ${SIDE_PAD.fromZ.toFixed(3)} and ${SIDE_PAD.toZ.toFixed(3)} (${Math.min(...zs).toFixed(3)}..${Math.max(...zs).toFixed(3)}).`);
    for (const side of [-1, 1]) {
        for (let z = SIDE_PAD.fromZ + 0.02; z <= SIDE_PAD.toZ - SIDE_PAD.nose; z += 0.01) {
            const top = Math.max(...padRise.filter(([x, pz]) => Math.sign(x) === side && Math.abs(pz - z) < 0.01).map(([, , rise]) => rise));
            assert.ok(top > -0.004, `${label}: pad top ${top.toFixed(4)} m under the edge at z ${z.toFixed(2)}.`);
        }
    }
    // Beside the helmet, 3 cm clear of it: the faces towards the driver at |x| 0.136.
    assert.ok(padFace.min >= PAD_FACE_X - PAD_FACE_TOLERANCE && padFace.max <= PAD_FACE_X + PAD_FACE_TOLERANCE,
        `${label}: the pads' faces sit at |x| ${padFace.min.toFixed(4)}..${padFace.max.toFixed(4)} (${PAD_FACE_X} ± ${PAD_FACE_TOLERANCE}).`);

    // Beside the helmet, as in Driver's Eye footage: from the resting onboard
    // eye at the broadcast FOV each pad (face, top, seam and welt) covers at
    // most PAD_CORNER_SHARE of its lower corner on 16:9, 16:10, 4:3 and 2.17:1
    // (with and without Hor+). Under the low P26 rim they stay out of frame at
    // the slider's wide end and with the head turned too (a readout: the
    // head's full travel and yaw are where they can show).
    const padTriangles = [
        ...trianglesOf(padFaces, 0, Infinity, groupToBody),
        ...trianglesOf(rim, 0, Infinity, groupToBody).filter((_, t) => inTops(t * 3) || isWelt(colourAt(rimColour, t * 3))),
    ];
    const share = (aspect, fovV, yaw = 0) => lowerCornerShares(padTriangles, padCamera(eye, aspect, fovV, yaw), PAD_RASTER_WIDTH);
    // The raster clips at the near plane rather than dropping a triangle that
    // straddles it (the pads start behind the eye): one reaching from behind
    // the eye into the lower-right corner still covers it.
    const probe = padCamera(eye, 16 / 9, onboardVerticalFov(CHASE_TUNING.onboardFovH, 16 / 9, true));
    const straddling = [[0.1, -0.05, 0.02], [0.25, -0.08, -0.3], [0.05, -0.1, -0.3]]
        .map((point) => new THREE.Vector3(...point).applyMatrix4(probe.matrixWorld));
    const clippedShare = lowerCornerShares([{ points: straddling }], probe, PAD_RASTER_WIDTH);
    assert.ok(clippedShare.left === 0 && clippedShare.right > 0.1, `${label}: a triangle straddling the near plane is clipped, not skipped (${pct1(clippedShare.right)}).`);
    const shares = [];
    for (const fovH of [CHASE_TUNING.onboardFovH, CHASE_TUNING.onboardFovPilot]) {
        const row = [];
        for (const [aspect, name] of [[16 / 9, '16:9'], [16 / 10, '16:10'], [4 / 3, '4:3'], [2.17, '2.17:1']]) {
            let worst = 0;
            for (const horPlus of [false, true]) {
                const { left, right } = share(aspect, onboardVerticalFov(fovH, aspect, horPlus));
                worst = Math.max(worst, left, right);
                if (fovH === CHASE_TUNING.onboardFovH) {
                    assert.ok(left <= PAD_CORNER_SHARE && right <= PAD_CORNER_SHARE,
                        `${label}: the pads cover ${pct1(left)} / ${pct1(right)} of the lower corners at ${aspect.toFixed(2)}:1, ${fovH}°${horPlus ? ' Hor+' : ''} (max ${pct1(PAD_CORNER_SHARE)}).`);
                }
            }
            row.push(`${name} ${pct1(worst)}`);
        }
        shares.push(`${fovH}°: ${row.join(', ')}`);
    }
    const wide = share(16 / 9, onboardVerticalFov(CHASE_TUNING.onboardFovMax, 16 / 9, true)).right;
    const turned = share(16 / 9, onboardVerticalFov(CHASE_TUNING.onboardFovPilot, 16 / 9, true), -CHASE_TUNING.onboardMaxYaw).right;
    const turnedWide = share(16 / 9, onboardVerticalFov(CHASE_TUNING.onboardFovMax, 16 / 9, true), -VIEW_YAW).right;
    padReport.push(`  ${label} pads: faces at |x| ${padFace.min.toFixed(4)}..${padFace.max.toFixed(4)}; worst lower corner ${shares.join('; ')}; right corner ${pct1(wide)} at ${CHASE_TUNING.onboardFovMax}°, ${pct1(turned)} with the head turned right at ${CHASE_TUNING.onboardFovPilot}°, ${pct1(turnedWide)} turned ${THREE.MathUtils.radToDeg(VIEW_YAW).toFixed(0)}° at ${CHASE_TUNING.onboardFovMax}°`);

    // The coaming bead's crown is lifted, only the crown.
    const railLuminance = luminance(new THREE.Color(PALETTE.shell.rail));
    let crownLifted = 0;
    const rimPosition = rim.getAttribute('position');
    for (let i = 0; i < topsStart; i++) {
        const colour = colourAt(rimColour, i);
        if (isWelt(colour) || luminance(colour) <= railLuminance * 1.01) continue;
        const point = new THREE.Vector3().fromBufferAttribute(rimPosition, i).applyMatrix4(groupToBody);
        assert.ok(point.y - nearestEdge(edgeLoop, point).y > 0.0011, `${label}: a lifted bead vertex off the crown (${(point.y - nearestEdge(edgeLoop, point).y).toFixed(5)} m at ${point.toArray().map((v) => v.toFixed(3))}).`);
        assert.ok(luminance(colour) < railLuminance * 1.36, `${label}: the crown is lifted ×1.35 at most.`);
        crownLifted++;
    }
    assert.ok(crownLifted > 0, `${label}: the bead's crown is lifted.`);

    // No shell vertex above the lip from the onboard eye, head motion included:
    // the ray from the eye through it must pass through the opening, neither
    // under the coaming nor above it (only the bead may lie on the lip). Every
    // distinct position: the swept parts repeat each one across their creases.
    const vertices = [];
    const seen = new Set();
    for (const mesh of meshes) {
        if (mesh === mask) continue;
        const position = mesh.geometry.getAttribute('position');
        for (let i = 0; i < position.count; i++) {
            const key = `${Math.round(position.getX(i) * 1e5)},${Math.round(position.getY(i) * 1e5)},${Math.round(position.getZ(i) * 1e5)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            vertices.push(new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(groupToBody));
        }
    }
    assert.ok(vertices.length > (lowPower ? 450 : 1000), `${label}: ${vertices.length} shell positions checked.`);
    for (const [dx, dy, dz] of HEAD_MOTION) {
        const from = eye.clone().add(new THREE.Vector3(dx, dy, dz));
        for (const vertex of vertices) {
            // Behind the eye (the rear of the tub beside the headrest): no
            // onboard view, the head's yaw included, looks back there.
            if (vertex.z <= from.z) continue;
            const edgePoint = nearestEdge(edgeLoop, vertex);
            if (planDistance(vertex, edgePoint) < BEAD_REACH && vertex.y <= edgePoint.y + BEAD_RISE) continue;
            const ray = new THREE.Ray(from, vertex.clone().sub(from).normalize());
            const first = firstSurface(surroundings, ray);
            assert.ok(!first || !isExteriorTop(first) || first.normal.dot(ray.direction) > 0,
                `${label}: shell vertex (${vertex.toArray().map((v) => v.toFixed(3))}) covers the bodywork from eye +(${dx}, ${dy}, ${dz}).`);
        }
    }

    // The mask lid lies inside the opening, below the edge: seen through the
    // opening from any eye above it, so its pixels are always tub pixels.
    const lidPosition = mask.geometry.getAttribute('position');
    for (let i = 0; i < lidPosition.count; i++) {
        const point = new THREE.Vector3().fromBufferAttribute(lidPosition, i).applyMatrix4(groupToBody);
        const edgePoint = nearestEdge(edgeLoop, point);
        const inset = insidePlan(edgeLoop, point) ? planDistance(point, edgePoint) : -planDistance(point, edgePoint);
        assert.ok(inset > 0.008 && point.y < edgePoint.y, `${label}: mask vertex ${inset.toFixed(4)} m inside the edge.`);
    }

    // No hole: every view ray through the opening lands on the shell, or, at
    // the frame's edge with the head turned and lowered, grazes out past the
    // edge over the pads onto the car's own coaming outside the opening (the
    // camera-space bead starts ahead of the headrest's ramp, and the car's
    // rim lies 2 mm under the edge line). Every ray the mask covers lands on
    // the tub (the mask moves with it).
    const shellTriangles = meshes.filter((mesh) => mesh !== mask).flatMap((mesh) => trianglesOf(mesh.geometry, 0, Infinity, groupToBody));
    const tubTriangles = trianglesOf(tub, 0, Infinity, groupToBody);
    const lid = trianglesOf(openingLid(edgeLoop), 0, Infinity);
    const maskTriangles = trianglesOf(mask.geometry, 0, Infinity, groupToBody);
    // The FOV slider's default and widest at 16:9 and 21:9, the portrait
    // phone, head turns into both lower corners and the head at the edge of
    // its travel. The last frame lifts camera.js's vertical cap altogether:
    // the floor's job.
    const frames = [];
    let grazingRays = 0;
    for (const [aspect, fovs] of [[16 / 9, VIEW_FOVS], [2.17, VIEW_FOVS], [0.56, [CHASE_TUNING.onboardFovH]]]) {
        for (const fovH of fovs) {
            for (const turn of VIEW_TURNS) {
                for (const head of [HEAD_MOTION[0], HEAD_MOTION[4], HEAD_MOTION[7], HEAD_MOTION[8]]) {
                    frames.push({ aspect, fovH, fovVMax: VIEW_FOV_V_MAX, turn, head });
                }
            }
        }
    }
    frames.push({ aspect: 0.56, fovH: CHASE_TUNING.onboardFovH, fovVMax: 130, turn: VIEW_TURNS[1], head: HEAD_MOTION[4] });
    for (const { aspect, fovH, fovVMax, turn, head } of frames) {
        const from = eye.clone().add(new THREE.Vector3(...head));
        const camera = onboardCamera(from, aspect, fovH, fovVMax, turn);
        const where = `aspect ${aspect.toFixed(2)}, ${fovH}°, turn ${turn.map((v) => v.toFixed(2))}, head ${head.map((v) => v.toFixed(3))}`;
        let throughOpening = 0;
        let masked = 0;
        let grazing = 0;
        for (const ray of viewRays(camera, 48, Math.max(12, Math.round(48 / aspect)))) {
            if (anyHit(lid, ray)) {
                throughOpening++;
                if (!anyHit(shellTriangles, ray)) {
                    const coaming = firstSurface(surroundings, ray);
                    const point = coaming && ray.intersectTriangle(...coaming.points, false, new THREE.Vector3());
                    assert.ok(point && !insidePlan(edgeLoop, point) && Math.abs(coaming.normal.y) > 0.5,
                        `${label}: a ray through the opening misses the shell (${where}${point ? `, sees the car at ${point.toArray().map((v) => v.toFixed(3))}` : ''}).`);
                    grazing++;
                }
            }
            if (anyHit(maskTriangles, ray)) {
                masked++;
                assert.ok(anyHit(tubTriangles, ray), `${label}: the depth mask reaches past the tub (${where}).`);
            }
        }
        // Looking straight ahead from the resting eye, the mask saves most of
        // the tub's area. It shrinks as the head drops: the opening is then
        // seen at a grazing angle past the lid's 12 mm inset and 6 mm drop.
        if (turn === VIEW_TURNS[0] && head === HEAD_MOTION[0] && fovVMax <= VIEW_FOV_V_MAX) {
            assert.ok(throughOpening > 0 && masked > 0.6 * throughOpening, `${label}: the mask covers most of the tub (${masked}/${throughOpening}, ${where}).`);
            assert.equal(grazing, 0, `${label}: looking straight ahead every ray through the opening lands on the shell (${where}).`);
        }
        grazingRays += grazing;
    }

    padReport.push(`  ${label} opening: ${grazingRays} rays over ${frames.length} extreme views graze past the edge onto the car's coaming`);

    // The mask follows the live near plane, and its vertex shader (replayed
    // here) keeps each vertex's pixel while pulling it just past that plane.
    const view = onboardCamera(eye.clone().add(new THREE.Vector3(-0.02, -0.015, 0.02)), 16 / 9, 96, 70);
    mask.onBeforeRender(null, null, view);
    const maskDepth = mask.material.uniforms.uMaskDepth.value;
    assert.ok(Math.abs(maskDepth - view.near * 1.1) < 1e-9);
    assert.match(mask.material.vertexShader, /viewPosition\.xyz \*= uMaskDepth \/ max\(-viewPosition\.z, 1e-4\);/);
    const cockpitGroup = new THREE.Group();
    cockpitGroup.position.copy(DESIGN_EYE_BODY);
    cockpitGroup.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
    cockpitGroup.updateMatrixWorld(true);
    const modelView = new THREE.Matrix4().multiplyMatrices(view.matrixWorldInverse, cockpitGroup.matrixWorld);
    // The closest car surface under the tub is its liner wall, ~0.1 m away.
    const wall = new THREE.Vector4(0, 0, -0.1, 1).applyMatrix4(view.projectionMatrix);
    const nearestWorld = wall.z / wall.w;
    for (let i = 0; i < lidPosition.count; i++) {
        const original = new THREE.Vector4().fromBufferAttribute(lidPosition, i).setW(1).applyMatrix4(modelView);
        const slid = original.clone();
        slid.multiplyScalar(maskDepth / Math.max(-original.z, 1e-4)).setW(1);
        const a = original.clone().applyMatrix4(view.projectionMatrix);
        const b = slid.clone().applyMatrix4(view.projectionMatrix);
        assert.ok(Math.abs(a.x / a.w - b.x / b.w) < 1e-6 && Math.abs(a.y / a.w - b.y / b.w) < 1e-6, 'Same pixel.');
        assert.ok(b.z / b.w > -1 && b.z / b.w < nearestWorld, 'Just past the near plane: nearer than any world surface.');
    }

    // Disposal: each resource exactly once, then quiet.
    const owned = [...meshes.map((mesh) => mesh.geometry), mask.material];
    const counts = new Map(owned.map((resource) => [resource, 0]));
    for (const resource of owned) {
        const own = resource.dispose.bind(resource);
        resource.dispose = () => {
            counts.set(resource, counts.get(resource) + 1);
            own();
        };
    }
    shell.dispose();
    shell.dispose();
    assert.ok([...counts.values()].every((count) => count === 1), `${label}: every shell resource is freed once.`);
    assert.equal(shell.group.parent, null);
    materials.dispose();
}
for (const line of padReport) console.log(line);

// Options: no mask, and an explicit material for the solid parts.
{
    const materials = createCockpitMaterials();
    const override = new THREE.MeshBasicMaterial();
    const shell = createCockpitShell({ materials, material: override, depthMask: false });
    const names = shell.group.children.map((mesh) => mesh.name);
    assert.deepEqual(names.sort(), ['cockpit-carbon-tub', 'cockpit-padded-rim', 'cockpit-side-pads']);
    assert.equal(shell.depthMask, null);
    assert.equal(shell.group.getObjectByName('cockpit-padded-rim').material, override);
    assert.equal(shell.group.getObjectByName('cockpit-side-pads').material, override);
    assert.equal(shell.group.getObjectByName('cockpit-carbon-tub').material, materials.tub());
    shell.dispose();
    override.dispose();
    materials.dispose();
}

// ── Steer: live cars show the physics angle, the replay its recorded one ─
{
    const rig = buildCar();
    const surface = { height: 0, gradient: 0, bank: 0 };
    const front = rig.wheels.find((wheel) => wheel.axle === 'front' && wheel.side < 0);
    const steerOf = (state) => {
        for (let i = 0; i < 240; i++) updateCarRig(rig, state, surface, 1 / 60, { gLong: 0, gLat: 0 });
        return front.steer.rotation.y;
    };
    const base = { x: 0, z: 0, heading: 0, vForward: 60, vLateral: 0, yawRate: 0, slip: 0, steer: 0.2 };
    // Live cars and bots show the angle the physics used (falloff and
    // counter-steer assist included), whatever the input says.
    const falloff = 1 + 60 * CAR.steerSpeedFalloff;
    const ackermannInner = 1.15; // car.js ACKERMANN_INNER
    const live = steerOf({ ...base, out: { steerAngle: (CAR.maxSteerAngle * 0.2) / falloff } });
    const counterSteer = steerOf({ ...base, out: { steerAngle: -0.05 } });
    const replay = steerOf({ ...base });
    assert.ok(Math.abs(Math.abs(live) - (CAR.maxSteerAngle * 0.2) / falloff) < 0.01, 'Live cars keep the physics falloff.');
    assert.ok(Math.abs(counterSteer + 0.05 * ackermannInner) < 0.005, 'Counter-steer turns the tyres against the input; the left wheel is then the inner one.');
    assert.ok(Math.abs(Math.abs(replay) - CAR.maxSteerAngle * 0.2) < 0.01, 'The replay steers by its recorded angle.');
    rig.dispose();
}

// ── Wheel framing: 'close' frozen, 'full' holds the whole wheel ─────────
// Mounted as camera.js's chassis lock poses the cockpit (cockpit-selftest's
// view): the group at the design eye, the camera ONBOARD_EYE away and
// pitched onboardPitch down.
const VIEW_TILT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), CHASE_TUNING.onboardPitch);
const EYE_IN_GROUP = new THREE.Vector3(-ONBOARD_EYE.side, ONBOARD_EYE.lift, -ONBOARD_EYE.forward);
/** Laptop and desktop windows (spec §7): the 'full' default's matrix. */
const WIDE_VIEWS = [[1920, 1080], [1440, 900], [1920, 970], [1536, 730], [1366, 657]];
/** Phones and a portrait window: 'close' by default, 'full' only by choice. */
const NARROW_VIEWS = [[844, 390], [812, 375], [390, 844]];
/**
 * The slider's ends and both styles' defaults. With WIDE_VIEWS this is the
 * L1 gate (living plan v2 §0): in 'full' the whole wheel stays in frame on
 * every laptop at every one of these FOVs.
 */
const SLIDER = [CHASE_TUNING.onboardFovMin, CHASE_TUNING.onboardFovH, CHASE_TUNING.onboardFovPilot, CHASE_TUNING.onboardFovMax];
const sightLineNdc = (slope, fovV) => Math.tan(Math.atan(slope) + CHASE_TUNING.onboardPitch) / Math.tan(THREE.MathUtils.degToRad(fovV) / 2);
assert.deepEqual([...WHEEL_FRAMINGS], ['full', 'close']);
const cockpitNose = bodyTriangles.filter((t) => t.centroid.z > eye.z + 0.15 && t.centroid.y > 0.3 && Math.abs(t.centroid.x) < 0.6);
const ownerTable = [];
for (const lowPower of [false, true]) {
    const tier = lowPower ? 'low power' : 'desktop';
    const cockpit = createCockpit({ lowPower });
    const { group, steeringWheel } = cockpit;
    const gripMesh = group.getObjectByName('cockpit-wheel-grips');
    const bodyMesh = group.getObjectByName('cockpit-wheel-body');
    const display = group.getObjectByName('cockpit-display');
    const wheelAssembly = group.getObjectByName('cockpit-wheel-assembly');
    const hands = group.getObjectByName('cockpit-driver-hands');
    assert.ok(gripMesh && bodyMesh && display && wheelAssembly && hands, 'The framing anchors on the wheel\'s grips, body and display; the gloves hold it.');
    const vertex = new THREE.Vector3();
    /** NDC bounds of a subtree from the pitched onboard camera, every vertex. */
    const project = (camera, root) => {
        const bounds = new THREE.Box3();
        root.traverseVisible((object) => {
            if (!object.isMesh) return;
            const positions = object.geometry.attributes.position;
            for (let i = 0; i < positions.count; i++) {
                bounds.expandByPoint(vertex.fromBufferAttribute(positions, i).applyMatrix4(object.matrixWorld).project(camera));
            }
        });
        return bounds;
    };
    /** The camera in the body frame with the cockpit mounted on it (camera.js's chassis lock), the wheel framed. */
    const frame = (aspect, fovV, framing) => {
        const camera = new THREE.PerspectiveCamera(fovV, aspect, 0.045, 200);
        camera.position.copy(eye);
        camera.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -CHASE_TUNING.onboardPitch));
        camera.add(group);
        group.quaternion.copy(VIEW_TILT);
        group.position.copy(EYE_IN_GROUP).negate().applyQuaternion(VIEW_TILT);
        cockpit.update({ aspect, fov: fovV, hasModel: true, framing }, 0);
        camera.updateMatrixWorld(true);
        camera.remove(group);
        const placed = { scale: steeringWheel.scale.x, y: steeringWheel.position.y, z: steeringWheel.position.z };
        assert.ok(steeringWheel.scale.x === steeringWheel.scale.y && steeringWheel.scale.y === steeringWheel.scale.z, 'Uniform scale.');
        assert.ok(Object.values(placed).every(Number.isFinite), `${tier}: ${framing} frames ${aspect.toFixed(2)}:1 at ${fovV.toFixed(1)}°.`);
        return { camera, ...placed };
    };

    // 'close', rule and numbers frozen below: at the live pitch everywhere,
    // and on a 16:9 desktop at the calibration FOV, where the display clears
    // its floor, the same numbers at a steeper pitch.
    for (const [width, height] of [...WIDE_VIEWS, ...NARROW_VIEWS, [1024, 768]]) {
        const aspect = width / height;
        for (const fovH of [...SLIDER, 96]) {
            const fovV = onboardVerticalFov(fovH, aspect, false);
            const expected = frozenCloseFraming(aspect, fovV, CHASE_TUNING.onboardPitch);
            for (const framing of ['close', undefined, 'nonsense']) {
                const { scale, y, z } = frame(aspect, fovV, framing);
                assert.ok(Math.abs(scale - expected.scale) < 1e-12 && Math.abs(y - expected.y) < 1e-12 && z === expected.z,
                    `${tier}: '${framing}' at ${width}x${height}, ${fovH}° is the frozen framing (${scale}, ${y} vs ${expected.scale}, ${expected.y}).`);
            }
        }
    }
    {
        const fovV = onboardVerticalFov(CALIBRATION_FOV_H, 16 / 9, false);
        const steeper = frozenCloseFraming(16 / 9, fovV, CHASE_TUNING.onboardPitch + THREE.MathUtils.degToRad(2));
        const { scale, y } = frame(16 / 9, fovV, 'close');
        assert.ok(Math.abs(scale - steeper.scale) < 1e-12 && Math.abs(y - steeper.y) < 1e-12, `${tier}: 'close' on a 16:9 desktop at ${CALIBRATION_FOV_H}° hangs on its sight line, whatever the pitch below.`);
    }

    // 'full': every lofted grip vertex (thumb rests included) above the
    // floor across the laptop matrix under Hor+, and on phones by choice. The
    // top edge hangs between the 'close' sight line and the rim; the wheel
    // only shrinks where the floor binds.
    let lowestNdc = Infinity;
    for (const [width, height] of [...WIDE_VIEWS, ...NARROW_VIEWS]) {
        const aspect = width / height;
        for (const fovH of SLIDER) {
            const fovV = onboardVerticalFov(fovH, aspect, true);
            const where = `${tier} 'full' at ${width}x${height}, ${fovH}° (${fovV.toFixed(1)}° vertical)`;
            const { camera, scale } = frame(aspect, fovV, 'full');
            const grips = project(camera, gripMesh);
            lowestNdc = Math.min(lowestNdc, grips.min.y);
            assert.ok(grips.min.y >= ONBOARD_FRAMING.fullFloorNdc - 1e-9, `${where}: grip heel at NDC ${grips.min.y.toFixed(4)}, below the floor.`);
            assert.ok(grips.min.x > -1 && grips.max.x < 1, `${where}: both grips in frame (${grips.min.x.toFixed(3)}..${grips.max.x.toFixed(3)}).`);
            const body = project(camera, bodyMesh);
            assert.ok(body.max.y > sightLineNdc(WHEEL_TOP_SLOPE, fovV) - 0.01 && body.max.y < sightLineNdc(WHEEL_TOP_RIM_SLOPE, fovV) + 0.01,
                `${where}: top edge ${body.max.y.toFixed(3)} between the 'close' sight line and the rim.`);
            const screen = project(camera, display);
            assert.ok(screen.min.y > -1 && screen.max.y < body.max.y + 0.02, `${where}: the whole display is on screen.`);
            // Sized by the grips' span alone unless the floor binds.
            const referenceTanH = Math.min(Math.tan(THREE.MathUtils.degToRad(43)), Math.tan(THREE.MathUtils.degToRad(CHASE_TUNING.onboardFovVMax) / 2) * aspect);
            const distance = 0.62 + EYE_IN_GROUP.z;
            const byWidth = 0.48 * referenceTanH * distance / (WHEEL_BODY.gripHalfWidth + 0.48 * referenceTanH * WHEEL_BODY.gripZ);
            assert.ok(scale <= byWidth + 1e-12, `${where}: never larger than its width share.`);
            if (scale < byWidth - 1e-9) {
                assert.ok(grips.min.y < -0.9, `${where}: shrunk to x${(scale / byWidth).toFixed(3)} with the heel at ${grips.min.y.toFixed(3)}.`);
            }
            if (width === 1920 && height === 1080 && fovH === CHASE_TUNING.onboardFovH) {
                const span = (grips.max.x - grips.min.x) / 2;
                assert.ok(span > 0.4 && span < 0.46, `${where}: the wheel spans ${(span * 100).toFixed(1)}% of the width.`);
                assert.ok(grips.min.y < -0.9, `${where}: the heel reaches the bottom band (${grips.min.y.toFixed(3)}).`);
            }
        }
    }
    assert.ok(lowestNdc < -0.925, `${tier}: lowestZ bounds the loft without wasting the frame (lowest ${lowestNdc.toFixed(4)}).`);
    console.log(`  ${tier} 'full': lowest grip vertex at NDC ${lowestNdc.toFixed(4)} (floor ${ONBOARD_FRAMING.fullFloorNdc})`);

    // The owner's rule and D2 on the laptop set, from the real geometry: the
    // whole wheel (body, grips, panel, display) in frame in 'full', and in
    // both framings the P26 nose's silhouette at least D2_MARGIN_DEG above
    // the wheel and gloves across the frame's middle fifth. An onboard
    // style sets the default FOV (broadcast 75°, pilot 90°), the halo column
    // and the head; the resting frame depends on the FOV alone, so the two
    // FOVs cover both styles.
    if (!lowPower) {
        for (const [width, height] of LAPTOPS) {
            const aspect = width / height;
            for (const [style, fovH] of [['broadcast', CHASE_TUNING.onboardFovH], ['pilot', CHASE_TUNING.onboardFovPilot]]) {
                for (const framing of ['full', 'close']) {
                    const fovV = onboardVerticalFov(fovH, aspect, framing === 'full');
                    const where = `${width}x${height}, ${fovH}° (${style}), '${framing}'`;
                    const { camera } = frame(aspect, fovV, framing);
                    const wheel = project(camera, wheelAssembly).union(project(camera, display));
                    const gloves = project(camera, hands);
                    const box = {
                        left: (wheel.min.x + 1) / 2, right: (wheel.max.x + 1) / 2,
                        top: (1 - wheel.max.y) / 2, bottom: (1 - wheel.min.y) / 2,
                    };
                    if (framing === 'full') {
                        assert.ok(box.bottom <= OWNER_RULE.bottom && box.left >= OWNER_RULE.left && box.right <= OWNER_RULE.right && box.top >= 0,
                            `${where}: the whole wheel in frame (x ${pct(box.left)}..${pct(box.right)}, y ${pct(box.top)}..${pct(box.bottom)}; owner rule: bottom ≤ 97%, 1%..99% across).`);
                    }
                    // D2 per whole-percent column, from ray casts against the
                    // body's nose and the wheel and gloves as drawn.
                    camera.add(group);
                    camera.updateMatrixWorld(true);
                    const assembly = [];
                    steeringWheel.traverseVisible((object) => {
                        if (object.isMesh) assembly.push(...trianglesOf(object.geometry, 0, Infinity, object.matrixWorld));
                    });
                    camera.remove(group);
                    let margin = Infinity;
                    let marginAt = 0;
                    for (let column = 40; column <= 60; column++) {
                        const ndcX = (column / 100) * 2 - 1;
                        const nose = topHit(camera, cockpitNose, ndcX);
                        const top = topHit(camera, assembly, ndcX);
                        assert.ok(nose !== null && top !== null, `${where}: column ${column}% sees the nose and the wheel.`);
                        const degrees = elevation(camera, nose) - elevation(camera, top);
                        if (degrees < margin) {
                            margin = degrees;
                            marginAt = column;
                        }
                    }
                    assert.ok(margin >= D2_MARGIN_DEG, `${where}: D2, the nose ${margin.toFixed(2)}° above the wheel at x ${marginAt}% (min ${D2_MARGIN_DEG}°).`);
                    ownerTable.push(`  ${`${width}x${height}`.padEnd(9)} ${String(fovH).padStart(3)}° ${style.padEnd(9)} ${framing.padEnd(5)}`
                        + ` wheel x ${pct(box.left)}..${pct(box.right)} y ${pct(box.top)}..${pct(box.bottom)}`
                        + ` | gloves x ${pct((gloves.min.x + 1) / 2)}..${pct((gloves.max.x + 1) / 2)} bottom ${pct((1 - gloves.min.y) / 2)}`
                        + ` | D2 ${margin.toFixed(2)}° (x ${marginAt}%)`);
                }
            }
        }
    }

    // The presets are stateless: back to 'close' gives the frozen numbers again.
    const fovV = onboardVerticalFov(CHASE_TUNING.onboardFovH, 16 / 9, false);
    frame(16 / 9, onboardVerticalFov(CHASE_TUNING.onboardFovH, 16 / 9, true), 'full');
    const again = frame(16 / 9, fovV, 'close');
    const expected = frozenCloseFraming(16 / 9, fovV, CHASE_TUNING.onboardPitch);
    assert.ok(Math.abs(again.scale - expected.scale) < 1e-12 && Math.abs(again.y - expected.y) < 1e-12, `${tier}: 'close' after 'full'.`);
    cockpit.dispose();
}
console.log('  owner rule (\'full\') and D2 on the laptop set, from the P26 geometry:');
for (const line of ownerTable) console.log(line);

// ── Halo pillar width at the horizon row (readout, not a gate) ──────────
// The P26 pillar (halo_pillar) cut by the eye's horizontal plane, seen from
// the resting onboard eye at 16:9 through camera.js's pitched view, at the
// styles' FOVs and the slider's ends. The real bare tube reads 2–4% at 70–80°.
{
    const section = [];
    const position = lod0.halo_pillar.getAttribute('position');
    const index = lod0.halo_pillar.index;
    const count = index ? index.count : position.count;
    const corner = (k) => new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(k) : k);
    for (let k = 0; k < count; k += 3) {
        const points = [corner(k), corner(k + 1), corner(k + 2)];
        for (let e = 0; e < 3; e++) {
            const a = points[e];
            const b = points[(e + 1) % 3];
            if ((a.y - eye.y) * (b.y - eye.y) < 0) section.push(a.clone().lerp(b, (eye.y - a.y) / (b.y - a.y)));
        }
    }
    assert.ok(section.length > 4, 'The horizon row crosses the pillar.');
    const widths = SLIDER.map((fovH) => {
        const camera = onboardCamera(eye, 16 / 9, fovH, CHASE_TUNING.onboardFovVMax, [0, -CHASE_TUNING.onboardPitch, 0]);
        const xs = section.map((point) => point.clone().project(camera).x);
        return `${fovH}° ${pct1((Math.max(...xs) - Math.min(...xs)) / 2)}`;
    });
    console.log(`  halo pillar at the horizon row, 16:9: ${widths.join(', ')}`);
}

// ── ERS stand-in for the display (Game fills telemetry.ers) ─────────────
{
    const E = ERS_ESTIMATE;
    const top = CAR.maxSpeed;
    const run = (ers, throttle, brake, speed, seconds, overtake = false) => {
        for (let t = 0; t < seconds; t += 1 / 60) advanceErsEstimate(ers, throttle, brake, speed, top, 1 / 60, overtake);
        return ers;
    };
    /** A fresh estimate at this state of charge. */
    const charged = (ers, soc) => {
        resetErsEstimate(ers).soc = soc;
        return ers;
    };
    // The plain power curves: deploy unrationed from the top of its taper
    // down, harvest untapered from the bottom of its taper up.
    assert.ok(E.deployTaper[1] <= E.harvestTaper[0], 'The controller never rations deploy and harvest at the same charge.');
    const HIGH = E.harvestTaper[0];
    const LOW = E.deployTaper[1];
    const ers = createErsEstimate();
    assert.deepEqual({ ...ers }, { power: 0, soc: E.startSoc });
    assert.equal(advanceErsEstimate(ers, 1, 0, 50, top, 1 / 60), ers, 'In place: no per-frame allocation.');
    run(charged(ers, HIGH), 1, 0, 0, 2);
    assert.equal(ers.power, 0, 'No deploy standing on the grid.');
    run(ers, 1, 0, 0.6 * top, 1);
    assert.ok(ers.power > 0.95 && ers.soc < HIGH - 0.5 * E.deployRate, `Flat out mid-straight deploys (${ers.power.toFixed(3)}, soc ${ers.soc.toFixed(3)}).`);
    run(charged(ers, LOW), 1, 0, 0.99 * top, 1);
    assert.ok(ers.power < -0.4 && ers.soc > LOW, `Flat out at the end of a long straight it super-clips (${ers.power.toFixed(3)}).`);
    run(charged(ers, HIGH), 1, 0, 0.95 * top, 1, true);
    assert.ok(ers.power > 0.5, `The overtake mode deploys further up the straight (${ers.power.toFixed(3)}).`);
    run(ers, 1, 0, 0.99 * top, 1, true);
    assert.ok(ers.power > -0.01, `and never super-clips (${ers.power.toFixed(3)}).`);
    run(charged(ers, LOW), 0, 1, 0.7 * top, 1);
    assert.ok(ers.power < -0.95, `Braking harvests (${ers.power.toFixed(3)}).`);
    run(charged(ers, LOW), 0, 0, 0.7 * top, 1);
    assert.ok(Math.abs(ers.power + E.coastPower) < 0.01, `A lift harvests a little (${ers.power.toFixed(3)}).`);
    // The controller: nothing to deploy at the bottom of the taper, nothing
    // stored at its top, and neither end is reached by driving alone.
    run(charged(ers, E.deployTaper[0]), 1, 0, 0.6 * top, 1);
    assert.ok(ers.power <= 1e-6, `A store at the bottom of its taper deploys nothing (${ers.power}).`);
    run(charged(ers, E.harvestTaper[1]), 0, 1, 0.6 * top, 1);
    assert.ok(ers.power >= -1e-6, `A store at the top of its taper takes nothing under braking (${ers.power}).`);
    run(ers, 1, 0, 0.99 * top, 1);
    assert.ok(ers.power >= -1e-6, `nor clipping (${ers.power}).`);
    run(resetErsEstimate(ers), 1, 0, 0.6 * top, 60);
    assert.ok(ers.soc > E.deployTaper[0] - 0.02 && ers.power < 0.05, `A minute flat out never empties the store (soc ${ers.soc.toFixed(3)}, ${ers.power.toFixed(3)}).`);
    run(ers, 0, 1, 0.6 * top, 60);
    assert.ok(ers.soc < E.harvestTaper[1] + 0.02 && ers.power > -0.05, `A minute on the brakes never fills it (soc ${ers.soc.toFixed(3)}, ${ers.power.toFixed(3)}).`);
    // A power lagging behind the controller is still clamped at the store's ends.
    ers.soc = 0.001;
    ers.power = 1;
    run(ers, 1, 0, 0.6 * top, 0.5);
    assert.equal(ers.soc, 0);
    ers.soc = 0.999;
    ers.power = -1;
    run(ers, 0, 1, 0.6 * top, 0.5);
    assert.equal(ers.soc, 1);
    // A hidden tab's long frame integrates at most maxStep; garbage is a car at rest.
    charged(ers, HIGH);
    advanceErsEstimate(ers, 1, 0, 0.5 * top, top, 5);
    assert.ok(ers.soc >= HIGH - E.deployRate * E.maxStep - 1e-12, 'One long frame cannot drain the battery.');
    for (const garbage of [NaN, Infinity, -Infinity, undefined, null]) {
        advanceErsEstimate(ers, garbage, garbage, garbage, top, garbage);
        advanceErsEstimate(ers, 1, 0, garbage, garbage, 1 / 60);
        assert.ok(Number.isFinite(ers.power) && ers.soc >= 0 && ers.soc <= 1, 'Garbage never reaches the display.');
    }
}

// Over real driving (autopilot, the sim's fixed step, a 60 Hz display, the
// pedals and speed Game feeds it): the controller keeps the bars alive and
// clear of the ends on a power track and on Monaco, whose lap fills the store.
// An unmanaged store sat empty for over half of every lap here.
{
    const DISPLAY_TICKS = Math.round(1 / (60 * FIXED_DT));
    const frameDt = DISPLAY_TICKS * FIXED_DT;
    for (const slug of ERS_TRACKS) {
        const sim = createSimFromData(JSON.parse(readFileSync(new URL(`../../public/game-tracks/${slug}.json`, import.meta.url), 'utf8')));
        const input = { steer: 0, throttle: 0, brake: 0 };
        const ers = createErsEstimate();
        const settleFrames = Math.round(ERS_SETTLE_SECONDS / frameDt);
        let frames = 0;
        let empty = 0;
        let caution = 0;
        let full = 0;
        let idle = 0;
        let lowest = 1;
        let highest = 0;
        for (let tick = 0; tick < Math.round(ERS_DRIVE_SECONDS / FIXED_DT); tick++) {
            driveAutopilot(sim, input);
            sim.tick(input);
            if (tick % DISPLAY_TICKS !== 0) continue;
            const state = sim.state;
            advanceErsEstimate(ers, state.throttlePedal ?? state.throttle, state.brakePedal ?? state.brake, state.vForward, CAR.maxSpeed, frameDt);
            frames++;
            if (ers.soc <= 0.05) empty++;
            if (Math.round(ers.soc * SOC_SEGMENTS) <= SOC_CAUTION_SEGMENTS) caution++;
            if (ers.soc >= 0.97) full++;
            if (Math.abs(ers.power) <= 0.05) idle++;
            if (frames > settleFrames) {
                lowest = Math.min(lowest, ers.soc);
                highest = Math.max(highest, ers.soc);
            }
        }
        const share = (count) => count / frames;
        const summary = `empty ${pct(share(empty))}, caution ${pct(share(caution))}, full ${pct(share(full))}, idle ${pct(share(idle))}, soc ${lowest.toFixed(2)}..${highest.toFixed(2)}`;
        assert.ok(share(empty) < 0.05, `${slug}: the store sits empty (${summary}).`);
        assert.ok(share(caution) < 0.1, `${slug}: the SOC bar sits in its caution segments (${summary}).`);
        assert.ok(share(full) < 0.05, `${slug}: the store sits full (${summary}).`);
        assert.ok(share(idle) < 0.25, `${slug}: the MGU-K bar sits idle (${summary}).`);
        assert.ok(highest - lowest > 0.15, `${slug}: the SOC bar barely moves over a lap (${summary}).`);
        console.log(`  ers ${slug}: ${summary}`);
    }
}

console.log(`СЕЛФТЕСТ ОК: onboard framing on the P26 (${ONBOARD_FRAMING.key}) — contract eye, opening and floor, onboard views, tub under the lip, mask inside the tub, pads at |x| ${PAD_FACE_X} out of the ${CHASE_TUNING.onboardFovH}° corners, wheel steer, 'close' frozen, 'full' above its floor, owner rule and D2 on every laptop, ERS stand-in (managed over real laps).`);

// ── Helpers ──────────────────────────────────────────────────────────────

/**
 * cockpit.js's 'close' wheel framing with its numbers frozen here on purpose
 * (re-baselined once on the P26 R1 framing, car wave 4): 'close' must
 * reproduce it exactly. The pitch is the one input that may move (camera.js's
 * onboardPitch).
 */
function frozenCloseFraming(aspect, fovV, pitch) {
    const degToRad = THREE.MathUtils.degToRad;
    const rimSlope = -Math.tan(degToRad(10.474));
    const preferredSlope = -Math.tan(degToRad(14.5));
    const [eyeY, eyeZ, depth] = [0.04, 0.02, 0.62];
    const [halfWidth, top, widestZ, topZ, instrumentBottom, instrumentZ] = [0.181, 0.126, 0.025, 0, -0.036, 0.047];
    const tanV = Math.tan(degToRad(fovV) / 2);
    const referenceTanH = Math.min(Math.tan(degToRad(96) / 2), Math.tan(degToRad(73) / 2) * aspect);
    const distance = depth + eyeZ;
    const drop = top - instrumentBottom;
    const byWidth = 0.32 * referenceTanH * distance / (halfWidth + 0.32 * referenceTanH * widestZ);
    const floorSlope = Math.tan(Math.atan(-0.97 * tanV) - pitch);
    const neededSlope = (floorSlope * (distance - instrumentZ * byWidth) + drop * byWidth) / (distance - topZ * byWidth);
    const slope = THREE.MathUtils.clamp(neededSlope, preferredSlope, rimSlope);
    const byInstruments = Math.max(0.05, slope - floorSlope) * distance / (drop + slope * topZ - floorSlope * instrumentZ);
    const scale = Math.min(byWidth, byInstruments);
    return { scale, y: eyeY + slope * (distance - topZ * scale) - top * scale, z: -depth };
}

/**
 * Highest sight line in a screen column that meets `triangles`: NDC y,
 * stepped down from the top, then bisected. null when the column misses.
 */
function topHit(camera, triangles, ndcX) {
    const ray = new THREE.Ray();
    const point = new THREE.Vector3();
    const hits = (ndcY) => {
        point.set(ndcX, ndcY, 0.5).unproject(camera);
        ray.set(camera.position, point.sub(camera.position).normalize());
        return anyHit(triangles, ray);
    };
    let over = 1;
    let under = over;
    while (!hits(under)) {
        over = under;
        under -= 0.01;
        if (under < -1.6) return null;
    }
    for (let i = 0; i < 24; i++) {
        const middle = (over + under) / 2;
        if (hits(middle)) under = middle;
        else over = middle;
    }
    return under;
}

/** A sight line's NDC height as its elevation in the camera's frame (degrees). */
function elevation(camera, ndcY) {
    return THREE.MathUtils.radToDeg(Math.atan(ndcY * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)));
}

/**
 * The onboard camera as camera.js poses it (body frame): Ry(π) looks along
 * +Z, then the head's yaw and onboardPitch down, at a given vertical FOV.
 */
function padCamera(from, aspect, fovV, yaw = 0) {
    const camera = new THREE.PerspectiveCamera(fovV, aspect, 0.045, 100);
    camera.position.copy(from);
    camera.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI + yaw)
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -CHASE_TUNING.onboardPitch));
    camera.updateMatrixWorld(true);
    return camera;
}

/**
 * Share of the lower-left and lower-right quadrants of a `width`-pixel frame
 * that the triangles cover (the cockpit paints without depth, so every
 * projected pixel shows unless a later cockpit draw hides it). Each triangle
 * is clipped to the near plane first, as the GPU does: the pads start behind
 * the eye (SIDE_PAD.fromZ), so some of their triangles straddle it.
 */
function lowerCornerShares(triangles, camera, width) {
    const height = Math.round(width / camera.aspect);
    const covered = new Uint8Array(width * height);
    for (const { points } of triangles) {
        const polygon = clipToNearPlane(points.map((point) => point.clone().applyMatrix4(camera.matrixWorldInverse)), -camera.near);
        const screen = polygon.map((point) => {
            point.applyMatrix4(camera.projectionMatrix);
            return [(point.x + 1) * 0.5 * width, (1 - point.y) * 0.5 * height];
        });
        for (let k = 1; k + 1 < screen.length; k++) {
            rasterise(covered, width, height, screen[0], screen[k], screen[k + 1]);
        }
    }
    let left = 0;
    let right = 0;
    for (let y = Math.ceil(height / 2); y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (covered[y * width + x]) {
                if (x < width / 2) left++;
                else right++;
            }
        }
    }
    const quadrant = (width / 2) * (height - Math.ceil(height / 2));
    return { left: left / quadrant, right: right / quadrant };
}

/**
 * Sutherland-Hodgman against the near plane in view space: the part of a
 * convex polygon at z ≤ planeZ (in front of the camera), 0 to n + 1 vertices.
 *
 * @param {THREE.Vector3[]} polygon view-space vertices
 * @param {number} planeZ the near plane, -camera.near
 * @returns {THREE.Vector3[]}
 */
function clipToNearPlane(polygon, planeZ) {
    const clipped = [];
    for (let k = 0; k < polygon.length; k++) {
        const current = polygon[k];
        const next = polygon[(k + 1) % polygon.length];
        const currentIn = current.z <= planeZ;
        if (currentIn) clipped.push(current);
        if (currentIn !== (next.z <= planeZ)) {
            clipped.push(current.clone().lerp(next, (planeZ - current.z) / (next.z - current.z)));
        }
    }
    return clipped;
}

/** Marks the pixel centres inside a screen-space triangle, either winding. */
function rasterise(covered, width, height, a, b, c) {
    const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
    const minY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
    for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
            const px = x + 0.5;
            const py = y + 0.5;
            const w0 = (b[0] - px) * (c[1] - py) - (c[0] - px) * (b[1] - py);
            const w1 = (c[0] - px) * (a[1] - py) - (a[0] - px) * (c[1] - py);
            const w2 = (a[0] - px) * (b[1] - py) - (b[0] - px) * (a[1] - py);
            if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) covered[y * width + x] = 1;
        }
    }
}

/** Linear luminance (Rec. 709) of a THREE.Color. */
function luminance(colour) {
    return 0.2126 * colour.r + 0.7152 * colour.g + 0.0722 * colour.b;
}

/** A share as a percentage with two decimals, for messages. */
function pct1(share) {
    return `${(100 * share).toFixed(2)}%`;
}

/** A share as a percentage with one decimal, for messages. */
function pct(share) {
    return `${(100 * share).toFixed(1)}%`;
}

/** Every triangle of a geometry (indexed or not), optionally transformed, with its normal, box and centroid. */
function trianglesOf(geometry, start, count, matrix = null) {
    const position = geometry.getAttribute('position');
    const index = geometry.index;
    const total = (index ? index.count : position.count) / 3;
    const out = [];
    for (let t = start; t < Math.min(total, start + count); t++) {
        const points = [0, 1, 2].map((k) => {
            const point = new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(t * 3 + k) : t * 3 + k);
            return matrix ? point.applyMatrix4(matrix) : point;
        });
        const normal = new THREE.Triangle(...points).getNormal(new THREE.Vector3());
        const box = new THREE.Box3().setFromPoints(points);
        const centroid = points[0].clone().add(points[1]).add(points[2]).divideScalar(3);
        out.push({ points, normal, box, centroid });
    }
    return out;
}

function castDown(triangles, point) {
    const ray = new THREE.Ray(new THREE.Vector3(point.x, 1.2, point.z), new THREE.Vector3(0, -1, 0));
    const hit = new THREE.Vector3();
    let best = null;
    for (const triangle of triangles) {
        if (point.x < triangle.box.min.x || point.x > triangle.box.max.x || point.z < triangle.box.min.z || point.z > triangle.box.max.z) continue;
        if (ray.intersectTriangle(...triangle.points, false, hit) && (!best || hit.y > best.point.y)) {
            best = { point: hit.clone(), normal: triangle.normal.y < 0 ? triangle.normal.clone().negate() : triangle.normal };
        }
    }
    return best;
}

/** The nearest triangle along a ray, either facing. */
function firstSurface(triangles, ray) {
    const hit = new THREE.Vector3();
    let best = null;
    let bestDistance = Infinity;
    for (const triangle of triangles) {
        if (!ray.intersectsBox(triangle.box)) continue;
        if (ray.intersectTriangle(...triangle.points, false, hit)) {
            const distance = hit.distanceTo(ray.origin);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = triangle;
            }
        }
    }
    return best;
}

function anyHit(triangles, ray) {
    const hit = new THREE.Vector3();
    for (const triangle of triangles) {
        if (!ray.intersectsBox(triangle.box)) continue;
        if (ray.intersectTriangle(...triangle.points, false, hit)) return true;
    }
    return false;
}

/**
 * The edge point nearest a point in plan (x, z): on the headrest's ramp a
 * nearest point in 3D would slide up the slope towards a point above it.
 */
function nearestEdge(loop, point) {
    let best = loop[0];
    let bestDistance = Infinity;
    for (let i = 0; i < loop.length - 1; i++) {
        const a = loop[i];
        const b = loop[i + 1];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const t = THREE.MathUtils.clamp(((point.x - a.x) * dx + (point.z - a.z) * dz) / Math.max(dx * dx + dz * dz, 1e-12), 0, 1);
        const closest = new THREE.Vector3().lerpVectors(a, b, t);
        const distance = planDistance(point, closest);
        if (distance < bestDistance) {
            bestDistance = distance;
            best = closest;
        }
    }
    return best;
}

function planDistance(a, b) {
    return Math.hypot(a.x - b.x, a.z - b.z);
}

/** Whether a point lies inside the edge loop in plan (the loop closed across its rear ends). */
function insidePlan(loop, point) {
    let inside = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const a = loop[i];
        const b = loop[j];
        if ((a.z > point.z) !== (b.z > point.z) && point.x < ((b.x - a.x) * (point.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
    }
    return inside;
}

/** The opening's lid at edge height, 3 mm inside the edge (rays that clearly pass through it). */
function openingLid(loop) {
    const centre = new THREE.Vector3(0, 0, (loop[0].z + loop[Math.floor(loop.length / 2)].z) / 2);
    const inset = loop.map((point) => {
        const inward = centre.clone().sub(point).setY(0).normalize();
        return point.clone().addScaledVector(inward, 0.003);
    });
    const faces = THREE.ShapeUtils.triangulateShape(inset.map((point) => new THREE.Vector2(point.x, point.z)), []);
    const geometry = new THREE.BufferGeometry().setFromPoints(inset);
    geometry.setIndex(faces.flat());
    return geometry;
}

/**
 * The onboard camera in the body frame: Ry(π) looks along +Z (camera.js),
 * then the look yaw and the head's pitch and roll.
 */
function onboardCamera(from, aspect, fovH, fovVMax, [yaw, pitch, roll] = [0, 0, 0]) {
    const fovV = Math.min(fovVMax, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fovH / 2)) / aspect)));
    const camera = new THREE.PerspectiveCamera(fovV, aspect, 0.045, 100);
    camera.position.copy(from);
    camera.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI + yaw)
        .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, 0, roll)));
    camera.updateMatrixWorld(true);
    return camera;
}

function* viewRays(camera, columns, rows) {
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
            const ndc = new THREE.Vector3(((column + 0.5) / columns) * 2 - 1, 1 - ((row + 0.5) / rows) * 2, 0.5);
            const direction = ndc.unproject(camera).sub(camera.position).normalize();
            yield new THREE.Ray(camera.position.clone(), direction);
        }
    }
}
