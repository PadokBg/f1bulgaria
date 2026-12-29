import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { CHASE_TUNING, onboardVerticalFov } from '../../resources/js/game/camera.js';
import { WHEEL_TOP_RIM_SLOPE, WHEEL_TOP_SLOPE, createCockpit } from '../../resources/js/game/cockpit.js';
import { PULL_ENVELOPE, pullEnvelope } from '../../resources/js/game/cockpitActions.js';
import { DISPLAY_LIGHTS, DISPLAY_SCREEN } from '../../resources/js/game/cockpitDisplay.js';
import * as cockpitDisplay from '../../resources/js/game/cockpitDisplay.js';
import { createCockpitEvents } from '../../resources/js/game/cockpitEvents.js';
import { ONBOARD_EYE } from '../../resources/js/game/cockpitFraming.js';
import { GLOVE_POSE } from '../../resources/js/game/cockpitHands.js';
import { COCKPIT_LAYOUT, THUMB_REACH, thumbReachOf, validateLayout } from '../../resources/js/game/cockpitLayout.js';
import { PALETTE, createCockpitMaterials, shade, tubShade } from '../../resources/js/game/cockpitMaterials.js';
import {
    GRIP_ENVELOPE, OVERTAKE_BUTTON, PANEL_BOUNDS, PANEL_TIERS, WHEEL_BODY, createCockpitWheel,
} from '../../resources/js/game/cockpitWheel.js';
import { createGesture } from '../../resources/js/game/visorTimeline.js';
import { probeAllocations } from './lib/allocation-probe.mjs';

// Ceilings per owning module ([desktop, low power]). Each module may spend up
// to its slice; the shared totals below stay binding even when every slice is
// full. `textures` counts the module's printed surfaces (material.map); every
// other texture slot is covered by the shared TEXTURE_BUDGET. Depth-only draws
// (the shell's early-Z mask) count as meshes: they are draw calls.
// Living cockpit (plan v2 §7): the display keeps one reserve mesh (a blink
// mesh, only if phone profiling demands it); the driver gains the digits,
// the tear-off's free fist and its film (the last two hidden at rest).
const PART_BUDGET = {
    wheel: [{ meshes: 5, triangles: 9000, textures: 1 }, { meshes: 5, triangles: 4500, textures: 1 }],
    display: [{ meshes: 4, triangles: 1500, textures: 2 }, { meshes: 4, triangles: 1500, textures: 2 }],
    // Ultra U2 GLOVES: desktop 10,500 (plan v2 §6.3) for the facet-free free fist.
    driver: [{ meshes: 6, triangles: 10500, textures: 1 }, { meshes: 6, triangles: 5000, textures: 1 }],
    shell: [{ meshes: 4, triangles: 2500, textures: 2 }, { meshes: 4, triangles: 1200, textures: 2 }],
    halo: [{ meshes: 1, triangles: 320, textures: 0 }, { meshes: 1, triangles: 240, textures: 0 }],
};
// Whole-assembly ceilings ([desktop, low power]). Built meshes, and the
// meshes drawn at rest (no gesture running); ACTIONS and HANDS add the
// drawn-at-rest assertion with the meshes that are hidden at rest.
const MESH_BUDGET = [20, 20];
const MESH_DRAWN_AT_REST = [18, 18];
const TRIANGLE_BUDGET = [22000, 12000];
const TEXTURE_BUDGET = 6;
const TEXTURE_SIZE_BUDGET = 1024;
// 15 since W7's second step: the sleeves' 'suit', the same program as the other plain kinds.
const MATERIAL_BUDGET = 15;
// cockpit.update with events fed (bytes per frame, TurboFan), measured in a
// probe module of its own (lib/cockpit-allocation-probe.mjs). At rest 48 were
// measured on 2026-09-25, all of it the lighting pass (pre-wave: 48 then
// too); without it ~0. A new object per frame adds 32 (the leak control), so
// the ceiling trips on one anywhere. A moving paddle adds its update-range
// records (X21's documented exception, ~0.25 KB a frame for ≤200 ms a pull;
// 202 measured with a shift every 13 frames).
const COCKPIT_REST_ALLOCATION = 64;
const COCKPIT_BARE_ALLOCATION = 8;
const COCKPIT_PULL_ALLOCATION = 300;
const PART_ROOTS = new Map([
    ['cockpit-wheel-assembly', 'wheel'], ['cockpit-display', 'display'],
    ['cockpit-driver-hands', 'driver'], ['cockpit-driver-forearms', 'driver'],
    ['cockpit-inner-shell', 'shell'], ['cockpit-fallback-halo', 'halo'],
]);
const partOf = object => {
    for (let node = object; node; node = node.parent) {
        if (PART_ROOTS.has(node.name)) return PART_ROOTS.get(node.name);
    }
    return null;
};
// Every texture a material samples: map slots and custom shader uniforms.
const texturesOf = material => [
    ...Object.values(material).filter(value => value?.isTexture),
    ...Object.values(material.uniforms ?? {}).map(uniform => uniform?.value).filter(value => value?.isTexture),
];
const triangleCount = geometry => (geometry.index?.count ?? geometry.attributes.position.count) / 3;
const isDepthOnly = mesh => mesh.material.colorWrite === false;

// Framing is measured from the camera, which camera.js keeps ONBOARD_EYE away
// from the design eye the chassis-locked group is anchored at. Group frame =
// body x Ry(π), so body x and z flip; in camera space the group origin sits
// at minus that offset.
const EYE_IN_GROUP = new THREE.Vector3(-ONBOARD_EYE.side, ONBOARD_EYE.lift, -ONBOARD_EYE.forward);
// camera.js: the onboard FOV is horizontal (default, slider min..max), with
// the vertical capped; 'full' framing adds Hor+ beyond 16:9. Phones drive in
// landscape; 0.56 is a narrow window.
const { onboardFovH: DEFAULT_FOV_H, onboardFovMin, onboardFovMax, onboardPitch, wheelLock } = CHASE_TUNING;
// The FOV these numbers were measured at (the default before the onboard
// styles): the wheel's size belongs to the screen, and the width policy
// below was set there. DEFAULT_FOV_H is the broadcast style's 75°.
const CALIBRATION_FOV_H = 86;
// The FOV the wheel's physical size is defined at (cockpit.js WHEEL_SIZE_FOV_H).
const SIZE_FOV_H = 96;
// camera.js pitches the view onboardPitch below the chassis; the chassis-locked
// group therefore sits rotated by +pitch in camera space.
const PITCH = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), onboardPitch);
/** NDC y of a sight line `slope` (tan below the eye) through the pitched view. */
const sightLineNdc = (slope, tanV) => Math.tan(Math.atan(slope) + onboardPitch) / tanV;
const FRAMES = [
    { aspect: 16 / 9, fovH: DEFAULT_FOV_H },
    { aspect: 2.16, fovH: DEFAULT_FOV_H },
    { aspect: 0.56, fovH: DEFAULT_FOV_H },
    { aspect: 4 / 3, fovH: DEFAULT_FOV_H },
    // The slider zooms the wheel with the car; only the display floor may
    // shrink it (phones near the narrow end).
    { aspect: 16 / 9, fovH: onboardFovMax },
    { aspect: 16 / 9, fovH: SIZE_FOV_H },
    { aspect: 2.16, fovH: onboardFovMin },
    { aspect: 2.16, fovH: onboardFovMax },
    // Beyond ~2.3:1 the display floor takes over at the default FOV too.
    { aspect: 2.6, fovH: DEFAULT_FOV_H },
    // The calibration FOV, where the width policy was measured.
    { aspect: 16 / 9, fovH: CALIBRATION_FOV_H },
    { aspect: 2.16, fovH: CALIBRATION_FOV_H },
    { aspect: 0.56, fovH: CALIBRATION_FOV_H },
    { aspect: 4 / 3, fovH: CALIBRATION_FOV_H },
];
/** Up to this wheel angle (rad, ~R 50 m corners) the wheel and gloves stay this far below the horizon. */
const CLEAR_LOCK = 0.4;
const CLEAR_NDC = -0.05;
const PADDLE_CLEAR_NDC = -0.04;
// [framing, aspect]: 1920x1080, 1440x900, 1920x970, 1536x730, 1366x657,
// phones and an ultrawide window.
const LOCK_FRAMES = ['close', 'full'].flatMap(framing => [16 / 9, 1.6, 1.98, 2.1, 2.16, 2.6].map(aspect => [framing, aspect]));
// Every slider degree: the margin is least where the framing changes regime
// (the wheel reaching the rim line), which lands between the ends.
const SLIDER_FOVS = Array.from({ length: onboardFovMax - onboardFovMin + 1 }, (value, index) => onboardFovMin + index);

/**
 * Software raster of the fragments three.js would produce for `meshes` from
 * `camera` (pixel centres, perspective-correct view depth), in draw order:
 * meshes as given, triangles in index order. Back faces are reported, not
 * culled, so callers can model both the painter's result and true visibility.
 *
 * @param {THREE.Mesh[]} meshes
 * @param {(pixel: number, depth: number, meshIndex: number, front: boolean) => void} visit
 */
function rasterize(meshes, camera, width, height, visit) {
    const view = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const depth = [0, 0, 0];
    const sx = [0, 0, 0];
    const sy = [0, 0, 0];
    const modelView = new THREE.Matrix4();
    meshes.forEach((mesh, meshIndex) => {
        const positions = mesh.geometry.attributes.position;
        const index = mesh.geometry.index;
        const count = index ? index.count : positions.count;
        modelView.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
        for (let t = 0; t < count; t += 3) {
            let clipped = false;
            for (let k = 0; k < 3; k++) {
                view[k].fromBufferAttribute(positions, index ? index.getX(t + k) : t + k).applyMatrix4(modelView);
                depth[k] = -view[k].z;
                clipped ||= depth[k] < camera.near;
                view[k].applyMatrix4(camera.projectionMatrix);
                sx[k] = (view[k].x + 1) / 2 * width;
                sy[k] = (1 - view[k].y) / 2 * height;
            }
            // Screen y points down: counter-clockwise in NDC is negative here.
            const area = (sx[1] - sx[0]) * (sy[2] - sy[0]) - (sx[2] - sx[0]) * (sy[1] - sy[0]);
            if (clipped || Math.abs(area) < 1e-12) continue;
            const front = area < 0;
            const minX = Math.max(0, Math.floor(Math.min(...sx)));
            const maxX = Math.min(width - 1, Math.ceil(Math.max(...sx)));
            const minY = Math.max(0, Math.floor(Math.min(...sy)));
            const maxY = Math.min(height - 1, Math.ceil(Math.max(...sy)));
            for (let y = minY; y <= maxY; y++) {
                for (let x = minX; x <= maxX; x++) {
                    const px = x + 0.5;
                    const py = y + 0.5;
                    const w0 = ((sx[1] - px) * (sy[2] - py) - (sx[2] - px) * (sy[1] - py)) / area;
                    const w1 = ((sx[2] - px) * (sy[0] - py) - (sx[0] - px) * (sy[2] - py)) / area;
                    const w2 = 1 - w0 - w1;
                    if (w0 < 0 || w1 < 0 || w2 < 0) continue;
                    visit(y * width + x, 1 / (w0 / depth[0] + w1 / depth[1] + w2 / depth[2]), meshIndex, front);
                }
            }
        }
    });
}

/**
 * Where the cockpit's painter's order (no depth test, front faces only) shows
 * a surface more than 1 mm behind the nearest one. Returns the covered pixel
 * count and mismatches per "painted over nearer" mesh pair.
 */
function painterErrors(meshes, camera, width, height) {
    const painted = new Int32Array(width * height).fill(-1);
    const paintedDepth = new Float64Array(width * height);
    const nearest = new Int32Array(width * height).fill(-1);
    const nearestDepth = new Float64Array(width * height).fill(Infinity);
    rasterize(meshes, camera, width, height, (pixel, depth, mesh, front) => {
        if (!front && meshes[mesh].material.side === THREE.FrontSide) return;
        painted[pixel] = mesh;
        paintedDepth[pixel] = depth;
        if (depth < nearestDepth[pixel]) {
            nearestDepth[pixel] = depth;
            nearest[pixel] = mesh;
        }
    });
    let covered = 0;
    const pairs = new Map();
    for (let pixel = 0; pixel < painted.length; pixel++) {
        if (painted[pixel] < 0) continue;
        covered++;
        if (paintedDepth[pixel] - nearestDepth[pixel] <= 0.001) continue;
        const key = `${meshes[painted[pixel]].name} over ${meshes[nearest[pixel]].name}`;
        pairs.set(key, (pairs.get(key) ?? 0) + 1);
    }
    return { covered, pairs };
}

/**
 * Pixels where a mesh's nearest surface is a back face (by more than 0.2 mm):
 * with back faces culled, a part wound inside out shows its far side or
 * nothing. Winding is judged on screen, independently of the normals.
 */
function insideOutPixels(mesh, camera, width, height) {
    const front = new Float64Array(width * height).fill(Infinity);
    const back = new Float64Array(width * height).fill(Infinity);
    rasterize([mesh], camera, width, height, (pixel, depth, index, isFront) => {
        const target = isFront ? front : back;
        target[pixel] = Math.min(target[pixel], depth);
    });
    let count = 0;
    for (let pixel = 0; pixel < front.length; pixel++) {
        if (back[pixel] + 0.0002 < front[pixel]) count++;
    }
    return count;
}

/** Positions (keyed to 1 µm) where a geometry's vertex normals disagree by more than maxDeg. */
function splitNormals(geometry, include, maxDeg) {
    const positions = geometry.attributes.position;
    const normals = geometry.attributes.normal;
    const byPosition = new Map();
    const point = new THREE.Vector3();
    for (let i = 0; i < positions.count; i++) {
        point.fromBufferAttribute(positions, i);
        if (!include(point)) continue;
        const key = `${point.x.toFixed(6)},${point.y.toFixed(6)},${point.z.toFixed(6)}`;
        if (!byPosition.has(key)) byPosition.set(key, []);
        byPosition.get(key).push(new THREE.Vector3().fromBufferAttribute(normals, i));
    }
    const limit = THREE.MathUtils.degToRad(maxDeg);
    const split = [];
    for (const [key, list] of byPosition) {
        if (list.some(a => list.some(b => a.angleTo(b) > limit))) split.push(key);
    }
    return { positions: byPosition.size, split };
}

// shade() (K1): occlusion is a pure multiplier on the albedo; the default leaves it untouched.
const plain = shade(new THREE.BoxGeometry(1, 1, 1), PALETTE.wheel.body);
const seen = [];
const halved = shade(new THREE.BoxGeometry(1, 1, 1), PALETTE.wheel.body, {
    occlusion: (index, position, normal) => { seen.push(index, position.isVector3, normal.isVector3); return 0.5; },
});
assert.equal(plain.index, null, 'shaded geometry is expanded so faces keep their own shading');
assert.deepEqual([...halved.attributes.color.array], [...plain.attributes.color.array].map(value => value / 2));
assert.equal(seen.length, plain.attributes.position.count * 3);
assert.ok(seen.every(value => value !== false), 'occlusion callbacks receive the vertex position and normal');
assert.throws(() => shade(new THREE.BoxGeometry(1, 1, 1), 0xffffff, { profile: 'chrome' }));
const picked = shade(new THREE.BoxGeometry(1, 1, 1), () => PALETTE.wheel.body);
assert.deepEqual([...picked.attributes.color.array], [...plain.attributes.color.array],
    'a per-vertex colour pick bakes exactly like a single colour');
// tubShade (owned by the lighting package): albedo x occlusion, never light.
const low = tubShade(-0.6, 1);
const high = tubShade(0, 1);
assert.ok([...low, ...high].every(value => Number.isFinite(value) && value >= 0));
assert.ok(high.every((value, channel) => value >= low[channel]), 'the footwell is never lighter than the rim');
assert.ok(tubShade(0, 0.5).every((value, channel) => value <= high[channel]), 'occlusion only darkens the lining');
assert.ok(Object.isFrozen(PALETTE.wheel), 'modules cannot repaint each other at runtime');
assert.ok(Object.isFrozen(WHEEL_BODY) && Object.isFrozen(GRIP_ENVELOPE) && Object.isFrozen(PANEL_BOUNDS));

// Contract K3, the grip envelope the hands pose against.
assert.deepEqual({ ...GRIP_ENVELOPE, innerX: [...GRIP_ENVELOPE.innerX], thumbRest: [...GRIP_ENVELOPE.thumbRest] }, {
    outerX: 0.25, innerX: [0.187, 0.2], frontZ: 0.046, backZ: -0.014, thumbRest: [0.182, 0.041, 0.047], thumbRestFrontZ: 0.0613,
}, 'K3 is a contract: change it with the hands, not alone');
// The display's overtake ring lies in the OT button's well: same centre,
// between the cap and the lip, just above the well floor.
{
    const ring = DISPLAY_LIGHTS.overtake;
    assert.ok(Math.abs(ring.x - OVERTAKE_BUTTON.x) < 1e-9 && Math.abs(ring.y - OVERTAKE_BUTTON.y) < 1e-9,
        `the overtake ring (${ring.x}, ${ring.y}) circles the OT button (${OVERTAKE_BUTTON.x}, ${OVERTAKE_BUTTON.y})`);
    assert.ok(ring.inner > OVERTAKE_BUTTON.capRadius && ring.outer <= OVERTAKE_BUTTON.wellRadius
        && ring.z > OVERTAKE_BUTTON.wellZ, 'the overtake ring sits on the well floor between cap and lip');
}

// The wheel-controls layout contract (living cockpit §4.1): cockpitLayout.js
// describes PDK-26 as the wheel and the display build it. Here against their
// exported constants and (per tier, below) the built geometry;
// living-contracts-selftest also reads the wheel's private tables from source.
const cloneLayout = value => JSON.parse(JSON.stringify(value));
{
    assert.deepEqual(validateLayout(COCKPIT_LAYOUT), [], 'PDK-26 is a valid layout');
    assert.equal(COCKPIT_LAYOUT.faceZ, WHEEL_BODY.frontZ, 'the layout\'s face plane is the wheel\'s');
    assert.deepEqual({ ...COCKPIT_LAYOUT.panel }, { ...PANEL_BOUNDS }, 'layout panel = PANEL_BOUNDS');
    assert.deepEqual({ ...COCKPIT_LAYOUT.screen }, { ...DISPLAY_SCREEN }, 'layout screen = DISPLAY_SCREEN');
    assert.deepEqual(cloneLayout(COCKPIT_LAYOUT.overtakeRing), cloneLayout(DISPLAY_LIGHTS.overtake), 'layout OT ring = DISPLAY_LIGHTS.overtake');
    assert.deepEqual(cloneLayout(COCKPIT_LAYOUT.rainRing), cloneLayout(DISPLAY_LIGHTS.rain), 'layout RAIN ring = DISPLAY_LIGHTS.rain');
    const { led, ...strip } = cloneLayout(COCKPIT_LAYOUT.shiftStrip);
    assert.deepEqual(strip, cloneLayout(DISPLAY_LIGHTS.strip), 'layout shift strip = DISPLAY_LIGHTS.strip');
    assert.deepEqual(led, cloneLayout(DISPLAY_LIGHTS.led), 'layout shift LEDs = DISPLAY_LIGHTS.led');
    const flags = COCKPIT_LAYOUT.flagLeds;
    assert.deepEqual([flags.x, flags.z, flags.radius, ...flags.ys],
        [DISPLAY_LIGHTS.flags.x, DISPLAY_LIGHTS.flags.z, DISPLAY_LIGHTS.flags.radius, ...DISPLAY_LIGHTS.flags.y], 'layout flag lenses = DISPLAY_LIGHTS.flags');
    const ot = COCKPIT_LAYOUT.buttons.find(entry => entry.role === 'overtake');
    assert.deepEqual([ot.x, ot.y, ot.capRadius], [OVERTAKE_BUTTON.x, OVERTAKE_BUTTON.y, OVERTAKE_BUTTON.capRadius], 'layout OT = OVERTAKE_BUTTON');

    // validateLayout reports broken layouts (a designer's next wheel).
    const broken = mutate => {
        const layout = cloneLayout(COCKPIT_LAYOUT);
        mutate(layout);
        return validateLayout(layout);
    };
    const reports = (problems, pattern, what) => assert.ok(problems.some(problem => pattern.test(problem)), `${what}: ${JSON.stringify(problems)}`);
    reports(broken(layout => { layout.buttons[0].y = 0.05; }), /L1 and L2: bezels overlap/, 'overlapping bezels');
    reports(broken(layout => { layout.buttons[3].id = 'L3'; }), /L3: duplicate id/, 'a duplicate id');
    reports(broken(layout => { Object.assign(layout.buttons[5], { x: 0.157, y: 0.020 }); }), /R2: inside the right thumb's reach/,
        'a lean target the thumb could press');
    reports(broken(layout => { layout.buttons[5].thumb = 'right'; }), /R2: a right thumb cannot reach it/, 'a press out of reach');
    reports(broken(layout => { layout.flagLeds.x = 0.088; }), /flagLeds: x 0.088/, 'flag lenses over the screen');
    reports(broken(layout => { layout.paddles.clutchLeft = { side: 'left', hinge: [-0.2, -0.02, -0.03], axis: [0, 1, 0], maxAngle: 0.3, lever: 0.1 }; }),
        /mirror pair/, 'a lone clutch paddle (FIA C9.2)');
}

// THUMB_REACH (the layout's thumb model) against the hands' authored glove,
// read only (HANDS owns GLOVE_POSE): the resting thumb tip is the reach's
// near end at the rest direction, the pivot lies inside the thumb's root
// (GLOVE_POSE v2: the thumb is one tube from its thenar pad to its tip), and
// the pad rests on the grip's thumb-rest dome.
{
    const { pivot, reach: [near, far], restDeg } = THUMB_REACH.right;
    const points = GLOVE_POSE.thumb.points;
    const tip = points[points.length - 1];
    const tipRadius = GLOVE_POSE.thumb.radius[GLOVE_POSE.thumb.radius.length - 1][1];
    const distance = Math.hypot(tip[0] - pivot[0], tip[1] - pivot[1]);
    const direction = THREE.MathUtils.radToDeg(Math.atan2(tip[1] - pivot[1], tip[0] - pivot[0]));
    assert.ok(distance >= near - 0.001 && distance <= far, `the resting thumb tip is ${(distance * 1000).toFixed(1)} mm from the pivot (reach ${near * 1000}-${far * 1000})`);
    assert.ok(Math.abs(direction - restDeg) < 0.1, `the resting thumb points at ${direction.toFixed(2)}° (THUMB_REACH.restDeg ${restDeg})`);
    const thumbCurve = new THREE.CatmullRomCurve3(points.map(point => new THREE.Vector3(...point)));
    const profile = GLOVE_POSE.thumb.radius;
    let inside = Infinity;
    for (let i = 0; i <= 200; i++) {
        const u = i / 200;
        const k = profile.findIndex(([at]) => at >= u);
        const [u0, r0] = profile[Math.max(0, k - 1)];
        const [u1, r1] = profile[k];
        const radius = u1 > u0 ? r0 + (r1 - r0) * (u - u0) / (u1 - u0) : r1;
        inside = Math.min(inside, thumbCurve.getPointAt(u).distanceTo(new THREE.Vector3(...pivot)) / radius);
    }
    assert.ok(inside < 1, `the thumb pivot lies inside the thumb's root (${inside.toFixed(2)} of its radius)`);
    assert.ok(Math.abs(tip[2] - tipRadius - GRIP_ENVELOPE.thumbRestFrontZ) < 0.001,
        `the thumb pad rests on the thumb rest (${((tip[2] - tipRadius) * 1000).toFixed(1)} mm vs ${GRIP_ENVELOPE.thumbRestFrontZ * 1000})`);
    // Each lean target is beyond the thumb it names (X23: a lean, never a press).
    for (const entry of COCKPIT_LAYOUT.buttons.filter(item => item.lean)) {
        const { inReach, distance: gap } = thumbReachOf(entry, entry.lean);
        assert.ok(!inReach && gap > far, `${entry.label}: ${(gap * 1000).toFixed(1)} mm from the ${entry.lean} thumb pivot`);
    }
}

const sliceOverruns = [];
const vertex = new THREE.Vector3();
const inRainRing = point => Math.hypot(point.x - DISPLAY_LIGHTS.rain.x, point.y - DISPLAY_LIGHTS.rain.y)
    <= DISPLAY_LIGHTS.rain.glow + 1e-6;
// The display's face lights (cap backlight discs, pointer glows; DISPLAY's
// faceLightAt) sit on the controls and crop with them, like the RAIN ring.
// Read through the namespace: the export lands with the DISPLAY package.
const onFaceLight = typeof cockpitDisplay.faceLightAt === 'function' ? cockpitDisplay.faceLightAt : () => false;
// Creation/disposal must work outside a browser as well as on low-power WebGL.
for (const lowPower of [false, true]) {
    const tier = lowPower ? 'low power' : 'desktop';
    const cockpit = createCockpit({ lowPower });
    assert.equal(typeof cockpit.setLightRig, 'function', 'the lighting pass has a hook into the cockpit');
    // Lighting may split or share kinds; the contract is that every K1 kind
    // resolves to a stable material and unknown kinds fail loudly.
    for (const kind of ['carbon', 'rubber', 'controls', 'fabric', 'suit', 'padding', 'trim', 'alloy', 'emissive']) {
        const material = cockpit.materials.get(kind);
        assert.ok(material?.isMaterial, `${kind} resolves to a material`);
        assert.equal(cockpit.materials.get(kind), material, `${kind} is one shared material, not one per call`);
    }
    assert.throws(() => cockpit.materials.get('chrome'), 'unknown kinds fail loudly instead of drawing magenta');
    const panel = cockpit.group.getObjectByName('cockpit-carbon-panel');
    assert.equal(cockpit.materials.map('panel', panel.material.map, { mask: true }), panel.material,
        'one textured material per surface kind');
    assert.ok('COCKPIT_PANEL_MASK' in panel.material.defines, 'the face reads its canvas alpha as lacquer or matte plate');
    assert.throws(() => cockpit.materials.map('panel', new THREE.Texture()), 'a second panel texture would add a draw state');

    // The wheel: five draws, one kind each, painted back to front.
    const wheelParts = cockpit.group.getObjectByName('cockpit-wheel-assembly');
    const wheelMesh = name => wheelParts.getObjectByName(name);
    assert.equal(wheelMesh('cockpit-wheel-body').material, cockpit.materials.get('carbon'),
        'the wheel shell and paddles are carbon');
    assert.equal(wheelMesh('cockpit-wheel-grips').material, cockpit.materials.get('rubber'));
    assert.equal(wheelMesh('cockpit-wheel-alloy').material, cockpit.materials.get('alloy'),
        'bezels, rotaries and fasteners are anodised metal');
    assert.equal(wheelMesh('cockpit-wheel-controls').material, cockpit.materials.get('controls'));
    const order = ['cockpit-wheel-body', 'cockpit-wheel-grips', 'cockpit-carbon-panel', 'cockpit-wheel-alloy',
        'cockpit-wheel-controls'].map(name => wheelMesh(name).renderOrder);
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'shell, grips, face, metal, caps: back to front');
    assert.ok(order.at(-1) < cockpit.group.getObjectByName('cockpit-display').getObjectByName('cockpit-telemetry').renderOrder,
        'the screen paints over its housing');

    // The rolled edges roll on both tiers: no hard line round the outline
    // (the body's front roll) or the display housing.
    const bodyRoll = splitNormals(wheelMesh('cockpit-wheel-body').geometry, point => point.z > 0.0245, 10);
    assert.ok(bodyRoll.positions > 50 && bodyRoll.split.length === 0,
        `${tier}: the shell's front roll is smooth, split normals at ${bodyRoll.split.slice(0, 4).join(' ')}`);
    // Only the housing: the N/PL guards below it and the column caps beside it are creased on purpose.
    const housingRoll = splitNormals(wheelMesh('cockpit-wheel-controls').geometry,
        point => Math.abs(point.x) < 0.102 && point.y > -0.016 && point.z > WHEEL_BODY.frontZ + 0.0002, 10);
    assert.ok(housingRoll.positions > 50 && housingRoll.split.length === 0,
        `${tier}: the display housing's edges are smooth, split normals at ${housingRoll.split.slice(0, 4).join(' ')}`);

    // The carbon body matches the extent cockpit.js frames it by.
    const bodyExtent = new THREE.Box3();
    const bodyPositions = wheelMesh('cockpit-wheel-body').geometry.attributes.position;
    for (let i = 0; i < bodyPositions.count; i++) {
        vertex.fromBufferAttribute(bodyPositions, i);
        if (vertex.z > -0.0065) bodyExtent.expandByPoint(vertex); // paddles sit behind
    }
    assert.ok(Math.abs(Math.max(-bodyExtent.min.x, bodyExtent.max.x) - WHEEL_BODY.halfWidth) < 0.0005, `${tier}: body half-width`);
    assert.ok(Math.abs(bodyExtent.max.y - WHEEL_BODY.top) < 0.0005, `${tier}: body top`);
    assert.ok(Math.abs(bodyExtent.max.z - WHEEL_BODY.frontZ) < 0.0005, `${tier}: face plane`);
    // 'full' framing sizes the wheel by its grips and floors it on their heel.
    {
        const positions = wheelMesh('cockpit-wheel-grips').geometry.attributes.position;
        let lowest = Infinity;
        let widest = 0;
        for (let i = 0; i < positions.count; i++) {
            vertex.fromBufferAttribute(positions, i);
            lowest = Math.min(lowest, vertex.y);
            widest = Math.max(widest, Math.abs(vertex.x));
        }
        // The widest section's outermost vertices straddle its centre depth.
        let depthSum = 0;
        let depthCount = 0;
        for (let i = 0; i < positions.count; i++) {
            vertex.fromBufferAttribute(positions, i);
            if (Math.abs(vertex.x) < widest - 0.0001) continue;
            depthSum += vertex.z;
            depthCount++;
        }
        const widestZ = depthSum / depthCount;
        assert.ok(Math.abs(lowest - WHEEL_BODY.lowestY) < 0.0005, `${tier}: grip heel at ${lowest}`);
        assert.ok(widest <= WHEEL_BODY.gripHalfWidth, `${tier}: grips ${widest} wide`);
        assert.ok(Math.abs(widestZ - WHEEL_BODY.gripZ) < 0.002, `${tier}: grips widest at z ${widestZ}`);
    }

    // The layout contract on the built wheel: every cap's apex, each rotary's
    // pointer, the rockers, the rollers and the shift blades are where
    // COCKPIT_LAYOUT says (the actions, the display and the hands aim at them).
    {
        const positionsOf = name => wheelMesh(name).geometry.attributes.position;
        const hasVertexAt = (positions, x, y, z) => {
            for (let i = 0; i < positions.count; i++) {
                vertex.fromBufferAttribute(positions, i);
                if (Math.abs(vertex.x - x) < 1e-6 && Math.abs(vertex.y - y) < 1e-6 && Math.abs(vertex.z - z) < 1e-6) return true;
            }
            return false;
        };
        /** Centre of the vertices within ±half of (x, y). */
        const centreNear = (positions, x, y, halfX, halfY) => {
            const box = new THREE.Box3();
            for (let i = 0; i < positions.count; i++) {
                vertex.fromBufferAttribute(positions, i);
                if (Math.abs(vertex.x - x) <= halfX && Math.abs(vertex.y - y) <= halfY) box.expandByPoint(vertex);
            }
            assert.ok(!box.isEmpty(), `${tier}: something is built at (${x}, ${y})`);
            return box.getCenter(new THREE.Vector3());
        };
        const controls = positionsOf('cockpit-wheel-controls');
        const alloy = positionsOf('cockpit-wheel-alloy');
        for (const entry of COCKPIT_LAYOUT.buttons) {
            assert.ok(hasVertexAt(controls, entry.x, entry.y, entry.capTopZ), `${tier}: ${entry.id} (${entry.label}) cap apex at (${entry.x}, ${entry.y}, ${entry.capTopZ})`);
        }
        for (const knob of COCKPIT_LAYOUT.rotaries) {
            let pointer = 0;
            for (let i = 0; i < controls.count; i++) {
                vertex.fromBufferAttribute(controls, i);
                if (Math.abs(vertex.z - knob.pointerZ) < 1e-5 && Math.hypot(vertex.x - knob.x, vertex.y - knob.y) < knob.knobRadius) pointer++;
            }
            assert.ok(pointer > 0, `${tier}: ${knob.id}'s pointer at z ${knob.pointerZ} on the knob at (${knob.x}, ${knob.y})`);
        }
        for (const rocker of COCKPIT_LAYOUT.rockers) {
            for (const positions of [alloy, controls]) {
                const centre = centreNear(positions, rocker.x, rocker.y, 0.012, 0.024);
                assert.ok(Math.hypot(centre.x - rocker.x, centre.y - rocker.y) < 1e-4, `${tier}: ${rocker.id} built at (${centre.x.toFixed(4)}, ${centre.y.toFixed(4)})`);
            }
        }
        for (const roller of COCKPIT_LAYOUT.rollers) {
            const centre = centreNear(alloy, roller.x, roller.y, 0.011, 0.011);
            assert.ok(Math.hypot(centre.x - roller.x, centre.y - roller.y) < 1e-4, `${tier}: ${roller.id} built at (${centre.x.toFixed(4)}, ${centre.y.toFixed(4)})`);
        }
        // The blades (with their red tips): the outline grown by the slab's
        // 1.2 mm bevel, both sides, behind the shell at the paddle's depth.
        const { blade, tipX, z } = COCKPIT_LAYOUT.paddles.upshift;
        const bevel = 0.0012;
        const bodyPositions = positionsOf('cockpit-wheel-body');
        for (const side of [-1, 1]) {
            const box = new THREE.Box3();
            for (let i = 0; i < bodyPositions.count; i++) {
                vertex.fromBufferAttribute(bodyPositions, i);
                if (vertex.z < -0.018 && vertex.y > 0.04 && Math.sign(vertex.x) === side) box.expandByPoint(vertex);
            }
            const expected = {
                inner: Math.min(...blade.map(([x]) => x)) - bevel, outer: tipX + bevel,
                bottom: Math.min(...blade.map(([, y]) => y)) - bevel, top: Math.max(...blade.map(([, y]) => y)) + bevel, back: z - bevel,
            };
            const built = {
                inner: Math.min(Math.abs(box.min.x), Math.abs(box.max.x)), outer: Math.max(Math.abs(box.min.x), Math.abs(box.max.x)),
                bottom: box.min.y, top: box.max.y, back: box.min.z,
            };
            for (const key of Object.keys(expected)) {
                assert.ok(Math.abs(built[key] - expected[key]) < 0.0003, `${tier}: the ${side > 0 ? 'right' : 'left'} blade's ${key} ${built[key].toFixed(5)} (layout ${expected[key].toFixed(5)})`);
            }
        }
    }

    // K3 on the built grips: outer edge, inner edge under the palm, front
    // face and thumb rests, so the gloves keep touching what they hold.
    const gripPositions = wheelMesh('cockpit-wheel-grips').geometry.attributes.position;
    const [restX, restY, restZ] = GRIP_ENVELOPE.thumbRest;
    const restDepth = GRIP_ENVELOPE.thumbRestFrontZ - restZ + 0.0001;
    const inRest = point => ((Math.abs(point.x) - restX) / 0.0151) ** 2 + ((point.y - restY) / 0.0276) ** 2
        + ((point.z - restZ) / restDepth) ** 2 <= 1;
    const restBounds = [new THREE.Box3(), new THREE.Box3()];
    let outer = 0;
    let front = -Infinity;
    let back = Infinity;
    let palmInner = Infinity;
    let palmInnerMax = 0;
    const palmSlices = new Map();
    for (let i = 0; i < gripPositions.count; i++) {
        vertex.fromBufferAttribute(gripPositions, i);
        if (inRest(vertex)) {
            restBounds[vertex.x > 0 ? 1 : 0].expandByPoint(vertex);
            continue;
        }
        outer = Math.max(outer, Math.abs(vertex.x));
        front = Math.max(front, vertex.z);
        back = Math.min(back, vertex.z);
        if (vertex.y > -0.04 && vertex.y < 0.02) {
            const key = `${Math.sign(vertex.x)}:${vertex.y.toFixed(5)}`;
            palmSlices.set(key, Math.min(palmSlices.get(key) ?? Infinity, Math.abs(vertex.x)));
        }
    }
    for (const inner of palmSlices.values()) {
        palmInner = Math.min(palmInner, inner);
        palmInnerMax = Math.max(palmInnerMax, inner);
    }
    assert.ok(palmSlices.size >= 4, `${tier}: the palm band has grip sections to measure`);
    assert.ok(outer <= GRIP_ENVELOPE.outerX, `${tier}: grip outer edge ${outer}`);
    assert.ok(palmInner >= GRIP_ENVELOPE.innerX[0] - 0.001 && palmInnerMax <= GRIP_ENVELOPE.innerX[1],
        `${tier}: grip inner edge under the palm ${palmInner}..${palmInnerMax}`);
    assert.ok(front <= GRIP_ENVELOPE.frontZ + 0.0005 && front >= GRIP_ENVELOPE.frontZ - 0.002,
        `${tier}: grip front face ${front}`);
    assert.ok(Math.abs(back - GRIP_ENVELOPE.backZ) < 0.0005, `${tier}: grip back face ${back}`);
    for (const [index, bounds] of restBounds.entries()) {
        const centre = bounds.getCenter(new THREE.Vector3());
        assert.ok(Math.abs(Math.abs(centre.x) - restX) < 0.001 && Math.abs(centre.y - restY) < 0.001
            && Math.sign(centre.x) === (index ? 1 : -1), `${tier}: thumb rest ${index} sits on its K3 centre`);
        assert.ok(Math.abs(bounds.max.z - GRIP_ENVELOPE.thumbRestFrontZ) < 0.0005,
            `${tier}: thumb rest ${index} front ${bounds.max.z} carries the thumb pad`);
    }

    const rig = {};
    cockpit.setLightRig(rig);
    assert.equal(cockpit.materials.lightRig, rig);
    const hands = cockpit.group.getObjectByName('cockpit-driver-hands');
    const forearms = cockpit.group.getObjectByName('cockpit-driver-forearms');
    const shell = cockpit.group.getObjectByName('cockpit-inner-shell');
    assert.ok(shell, 'the driver sits inside a continuous inner shell');
    assert.equal(shell.parent, cockpit.group, 'the tub stays fixed while the wheel turns');
    shell.traverse(object => {
        if (object.isMesh && object.material.side === THREE.DoubleSide && !isDepthOnly(object)) {
            assert.equal(object.material.forceSinglePass, true,
                `${object.name}: opaque double-sided panels need only one pass in the transparent queue`);
        }
    });
    const panelMap = panel.material.map;
    assert.equal(panelMap.generateMipmaps, true, 'the printed face (labels, lacquer, contact shadows) is mip-filtered when the wheel gets small');
    assert.equal(panelMap.minFilter, THREE.LinearMipmapLinearFilter);
    assert.ok(hands && forearms, 'the cockpit includes both gripping hands and connected forearms');
    assert.equal(hands.parent, cockpit.steeringWheel, 'gloves keep their grip when the wheel turns');
    assert.equal(forearms.parent, cockpit.group, 'elbows are independent of wheel rotation');
    const geometries = new Set();
    const materials = new Set();
    const textures = new Set();
    const parts = Object.fromEntries(Object.keys(PART_BUDGET)
        .map(part => [part, { meshes: 0, triangles: 0, textures: new Set() }]));
    let meshes = 0;
    let triangles = 0;
    cockpit.group.traverse(object => {
        if (!object.isMesh) {
            assert.equal(object.renderOrder, 0,
                `${object.name}: a Group's renderOrder sorts its whole subtree ahead of every mesh renderOrder`);
            return;
        }
        meshes++;
        assert.equal(object.castShadow, false);
        if (isDepthOnly(object)) {
            // An early-Z pre-mask: depth only, before every opaque draw.
            assert.equal(object.material.depthWrite, true, `${object.name}: a depth mask writes depth`);
            assert.ok(object.renderOrder < 0, `${object.name}: a depth mask draws before the world`);
            assert.equal(object.material.transparent, false, `${object.name}: a depth mask is opaque`);
        } else {
            assert.equal(object.material.depthWrite, false);
            assert.equal(object.material.depthTest, false);
            assert.equal(object.material.transparent, true, 'cockpit draws after transparent world effects');
            assert.ok(object.renderOrder >= 98, 'cockpit stays above smoke and ghost cars');
        }
        geometries.add(object.geometry);
        materials.add(object.material);
        for (const texture of texturesOf(object.material)) textures.add(texture);
        const meshTriangles = triangleCount(object.geometry);
        triangles += meshTriangles;
        const part = parts[partOf(object)];
        assert.ok(part, `${object.name} belongs to one owning module`);
        part.meshes++;
        part.triangles += meshTriangles;
        if (object.material.map) part.textures.add(object.material.map);
        for (const attribute of Object.values(object.geometry.attributes)) {
            assert.ok(attribute.array.every(Number.isFinite), `${object.name}: finite vertex data`);
        }
    });
    assert.ok(meshes <= MESH_BUDGET[Number(lowPower)], `${tier}: ${meshes} cockpit draws exceed ${MESH_BUDGET[Number(lowPower)]}`);
    assert.ok(MESH_DRAWN_AT_REST[Number(lowPower)] <= MESH_BUDGET[Number(lowPower)], 'the drawn-at-rest ceiling fits inside the built one');
    // The shipped cockpit builds the tear-off (cockpit.js defaults to
    // createTearOff), so the counts above include its film and material.
    const film = cockpit.group.getObjectByName('driver-tear-off-film');
    const freeFist = cockpit.group.getObjectByName('driver-free-fist');
    assert.ok(film?.isMesh && freeFist?.isMesh, `${tier}: the cockpit ships the tear-off's free fist and film`);
    // Drawn at rest (no tear-off running; its free fist and film stay hidden):
    // what a render reaches, with the car GLB loaded (the shell shows, the
    // fallback halo hides) and on the procedural fallback body, events fed
    // as Game feeds them.
    for (const hasModel of [true, false]) {
        cockpit.setTearOff(createGesture());
        cockpit.update({ hasModel, aspect: 16 / 9, fov: 55, events: createCockpitEvents(), time: 1 }, 0);
        let drawn = 0;
        cockpit.group.traverseVisible(object => { if (object.isMesh) drawn++; });
        assert.ok(drawn <= MESH_DRAWN_AT_REST[Number(lowPower)] && drawn <= meshes,
            `${tier}: ${drawn} cockpit draws at rest (${hasModel ? 'GLB' : 'fallback body'}) exceed ${MESH_DRAWN_AT_REST[Number(lowPower)]}`);
        assert.ok(!film.visible && !freeFist.visible, `${tier}: the tear-off's free fist and film are hidden at rest`);
        cockpit.setTearOff(null);
    }
    assert.ok(triangles <= TRIANGLE_BUDGET[Number(lowPower)],
        `${tier}: ${triangles} cockpit triangles exceed ${TRIANGLE_BUDGET[Number(lowPower)]}`);
    assert.ok(textures.size <= TEXTURE_BUDGET, `${tier}: ${textures.size} cockpit textures exceed ${TEXTURE_BUDGET}`);
    for (const texture of textures) {
        const { width = 0, height = 0 } = texture.image ?? {};
        assert.ok(width <= TEXTURE_SIZE_BUDGET && height <= TEXTURE_SIZE_BUDGET,
            `${texture.name || 'texture'}: ${width}x${height} exceeds ${TEXTURE_SIZE_BUDGET}px`);
    }
    // A module over its slice is reported at the end, so the other packages
    // still see their own functional assertions while it is being trimmed.
    for (const [name, { textures: partTextures, ...counts }] of Object.entries(parts)) {
        const budget = PART_BUDGET[name][Number(lowPower)];
        for (const [key, value] of Object.entries({ ...counts, textures: partTextures.size })) {
            if (value > budget[key]) sliceOverruns.push(`${tier} ${name}: ${value} ${key} > ${budget[key]}`);
        }
    }
    assert.ok(materials.size <= MATERIAL_BUDGET, `${tier}: ${materials.size} cockpit materials exceed ${MATERIAL_BUDGET}`);

    // The lighting hook sees the view camera the cockpit hangs from (Game.js
    // does not pass one in telemetry); an explicit telemetry.camera wins.
    const updateMaterials = cockpit.materials.update;
    let lightingCamera;
    let lightingTelemetry;
    cockpit.materials.update = (context, dt) => {
        assert.equal(context.group, cockpit.group);
        assert.equal(context.steeringWheel, cockpit.steeringWheel);
        lightingCamera = context.camera;
        lightingTelemetry = context.telemetry;
        updateMaterials(context, dt);
    };
    const halo = cockpit.group.getObjectByName('cockpit-fallback-halo');
    const frame = { hasModel: true, aspect: 16 / 9, fov: 55, night: 0.5, overtake: { available: true, active: false, charge: 1 } };
    cockpit.update(frame, 0);
    assert.equal(lightingCamera, null, 'a detached cockpit has no camera to light from');
    assert.equal(lightingTelemetry, frame, 'the materials see the whole telemetry object (K2)');
    assert.equal(halo.visible, false, 'never draw a second halo over the real model');
    cockpit.update({ hasModel: false, aspect: 16 / 9, fov: 55 }, 0);
    assert.equal(halo.visible, true);
    cockpit.steeringWheel.rotation.z = 0.7;
    cockpit.update({ steer: -1, aspect: 2.16, fov: 42 }, 1 / 60);
    assert.equal(cockpit.steeringWheel.rotation.z, 0.7, 'camera owns steering rotation');
    assert.equal(forearms.rotation.z, 0, 'turning the wheel cannot rotate the elbow frame');
    assert.ok(forearms.position.equals(cockpit.steeringWheel.position));
    assert.ok(forearms.scale.equals(cockpit.steeringWheel.scale), 'arms stay attached after a resize or FOV change');
    cockpit.steeringWheel.rotation.z = 0;
    // Every field of K2 is optional, and garbage never reaches the scene graph.
    for (const telemetry of [{}, { aspect: NaN, fov: Infinity, speedKph: NaN, gear: -3, rpm: -1 }, undefined, null]) {
        cockpit.update(telemetry, 1 / 30);
        assert.ok([cockpit.steeringWheel.position, cockpit.steeringWheel.scale].every(v => v.toArray().every(Number.isFinite)),
            'empty or broken telemetry still frames the wheel');
    }

    // The car's own parts (tub, pads, fallback halo) are chassis-locked: a FOV
    // or aspect change must not rescale them out of register with the GLB.
    // cockpit.update never refreshes local matrices, so compose them here.
    const carParts = [shell, halo];
    const poseOf = part => {
        part.updateMatrix();
        return part.matrix.clone();
    };
    cockpit.update({ aspect: 16 / 9, fov: onboardVerticalFov(DEFAULT_FOV_H, 16 / 9) }, 0);
    const poses = carParts.map(poseOf);
    cockpit.update({ aspect: 2.4, fov: onboardVerticalFov(onboardFovMin, 2.4) }, 0);
    carParts.forEach((part, index) => assert.ok(poseOf(part).equals(poses[index]), `${part.name} is not scaled with the FOV`));

    // Project actual surfaces: a combined AABB pairs the nearest knuckle
    // with the lowest wheel point, creating a corner that does not exist.
    const project = (camera, root, filter = () => true) => {
        const bounds = new THREE.Box3();
        root.traverseVisible(object => {
            if (!object.isMesh || isDepthOnly(object)) return;
            const positions = object.geometry.attributes.position;
            for (let i = 0; i < positions.count; i++) {
                vertex.fromBufferAttribute(positions, i);
                if (filter(vertex)) bounds.expandByPoint(vertex.applyMatrix4(object.matrixWorld).project(camera));
            }
        });
        return bounds;
    };
    // As camera.js's chassis lock poses it: the group at the design eye, the
    // camera ONBOARD_EYE away and pitched onboardPitch down; 'full' with the
    // Hor+ FOV Game.js turns on for it.
    const view = (aspect, fovH, steer = 0, framing = 'close') => {
        const fov = onboardVerticalFov(fovH, aspect, framing === 'full');
        const camera = new THREE.PerspectiveCamera(fov, aspect, 0.045, 2000);
        camera.add(cockpit.group);
        cockpit.group.quaternion.copy(PITCH);
        cockpit.group.position.copy(EYE_IN_GROUP).negate().applyQuaternion(PITCH);
        cockpit.steeringWheel.rotation.z = steer;
        cockpit.update({ aspect, fov, hasModel: true, framing }, 0);
        camera.updateMatrixWorld(true);
        return camera;
    };
    const release = camera => {
        camera.remove(cockpit.group);
        cockpit.group.position.set(0, 0, 0);
        cockpit.group.quaternion.identity();
        cockpit.steeringWheel.rotation.z = 0;
    };
    /** NDC y of the horizon straight ahead, at the eye's height in the chassis. */
    const horizonNdc = camera => new THREE.Vector3(0, EYE_IN_GROUP.y, -1000)
        .applyMatrix4(cockpit.group.matrixWorld).project(camera).y;
    const groupFromCamera = new THREE.Matrix4();

    for (const { aspect, fovH } of FRAMES) {
        // The wheel's size belongs to the screen's shape, not to the slider.
        const reference = view(aspect, CALIBRATION_FOV_H);
        const referenceScale = cockpit.steeringWheel.scale.x;
        release(reference);
        const camera = view(aspect, fovH);
        const fov = camera.fov;
        const label = `${tier} at ${aspect.toFixed(2)}:1, ${fovH}° (${fov.toFixed(1)}° vertical)`;
        assert.equal(lightingCamera, camera, 'the lighting hook receives the parent view camera');
        const everything = project(camera, cockpit.steeringWheel);
        assert.ok(everything.max.y < -0.12, `${label}: the wheel, display and gloves leave the road clear`);
        assert.ok(everything.min.x > -0.95 && everything.max.x < 0.95, `${label}: grips and gloves fit the width`);

        const body = project(camera, wheelMesh('cockpit-wheel-body'), point => point.z > -0.0065);
        const tanV = Math.tan(THREE.MathUtils.degToRad(fov) / 2);
        const widthShare = (body.max.x - body.min.x) / 2;
        // The top edge hangs on the Driver's Eye sight line, or higher (never
        // above the rim line) where the display would leave the frame.
        const preferred = sightLineNdc(WHEEL_TOP_SLOPE, tanV);
        const rim = sightLineNdc(WHEEL_TOP_RIM_SLOPE, tanV);
        assert.ok(body.max.y > preferred - 0.01 && body.max.y < rim + 0.01,
            `${label}: top edge ${body.max.y.toFixed(3)} between the sight line ${preferred.toFixed(3)} and the rim ${rim.toFixed(3)}`);
        // The telemetry is the instrument: all of it (screen, shift lights,
        // flag LEDs, the OT ring) stays on screen, and the grips show their
        // tops even when the frame crops their bottoms. The RAIN ring, round
        // a column button under the floor, and the face lights on the caps and
        // pointers crop with the face like their controls.
        const screen = project(camera, cockpit.group.getObjectByName('cockpit-display'), point => !inRainRing(point) && !onFaceLight(point));
        assert.ok(screen.min.y > -1 && screen.max.y < body.max.y + 0.02, `${label}: the whole display is on screen`);
        // 'close' frames by WHEEL_BODY's instrument floor: today's, below the
        // 16:9 screen's housing, so "Близък" keeps today's framing exactly.
        const floor = vertex.set(0, WHEEL_BODY.instrumentBottom, WHEEL_BODY.instrumentZ)
            .applyMatrix4(cockpit.steeringWheel.matrixWorld).project(camera).y;
        assert.ok(screen.min.y > floor, `${label}: the display sits above the floor the framing keeps`);
        if (floor > -0.9) {
            assert.ok(Math.abs(body.max.y - preferred) < 0.01, `${label}: with room for the display the wheel keeps the sight line`);
        }
        const grips = project(camera, wheelMesh('cockpit-wheel-grips'));
        assert.ok(grips.max.y > -1 && grips.max.y < body.max.y, `${label}: grip tops are on screen`);
        const scale = cockpit.steeringWheel.scale.x;
        assert.ok(scale <= referenceScale + 1e-9, `${label}: the FOV never grows the wheel (${scale} > ${referenceScale})`);
        // Only the display floor shrinks it, and only as far as it binds.
        const floorBinds = floor < -0.9;
        if (scale < referenceScale - 1e-9) {
            assert.ok(floorBinds, `${label}: shrunk to ${scale.toFixed(3)} with the floor at ${floor.toFixed(3)}`);
        }
        // Physically sized: 32% of a level 16:9 frame at SIZE_FOV_H (29.9%
        // through the view's 7° pitch, the body 7.5° under its axis), and at
        // the calibration FOV the Driver's Eye share of ~35-40% on desktop and
        // phones; the broadcast default (75°) zooms that to T1's 40-52%.
        if (floorBinds) {
            // The calibration FOV's ceiling, zoomed by the slider like the car
            // (the floor mostly lifts the wheel, 80° keeps ~40%).
            const zoom = Math.tan(THREE.MathUtils.degToRad(CALIBRATION_FOV_H) / 2) / Math.tan(THREE.MathUtils.degToRad(fovH) / 2);
            assert.ok(widthShare < 0.4 * zoom, `${label}: the display floor only shrinks the wheel (${(widthShare * 100).toFixed(1)}%)`);
        } else if (fovH === SIZE_FOV_H && aspect >= 1.5) {
            assert.ok(widthShare > 0.29 && widthShare < 0.34, `${label}: body spans ${(widthShare * 100).toFixed(1)}% of the width`);
        } else if (fovH === CALIBRATION_FOV_H && aspect >= 1.5) {
            assert.ok(widthShare > 0.35 && widthShare < 0.4, `${label}: body spans ${(widthShare * 100).toFixed(1)}% of the width`);
        } else if (fovH === CALIBRATION_FOV_H) {
            assert.ok(widthShare > 0.3 && widthShare < 0.36, `${label}: under the vertical cap the width policy holds ${(widthShare * 100).toFixed(1)}%`);
        }
        if (fovH === DEFAULT_FOV_H && aspect === 16 / 9) {
            // The display floor binds here at the 7° pitch: T1's range still holds.
            assert.ok(widthShare > 0.4 && widthShare < 0.52, `${label}: at the broadcast default the body spans ${(widthShare * 100).toFixed(1)}% (T1: 40-52%)`);
            console.log(`  ${label}: 'close' body spans ${(widthShare * 100).toFixed(1)}% of the width`);
        }

        // The interior never rises to the horizon from the lifted eye. The tub
        // reaches back beside the driver, so project only what is in front of
        // the near plane; everything, in view or not, stays below the eye, so
        // no clipped triangle can reach the horizon either.
        let shellTop = -Infinity;
        let aboveEye = 0;
        groupFromCamera.copy(cockpit.group.matrixWorld).invert();
        shell.traverse(object => {
            if (!object.isMesh || isDepthOnly(object)) return;
            const positions = object.geometry.attributes.position;
            for (let i = 0; i < positions.count; i++) {
                vertex.fromBufferAttribute(positions, i).applyMatrix4(object.matrixWorld);
                if (vertex.z <= -camera.near) {
                    const projected = vertex.clone().project(camera);
                    if (Math.abs(projected.x) <= 1) shellTop = Math.max(shellTop, projected.y);
                }
                // Height against the eye in the chassis frame, not the pitched view.
                if (vertex.applyMatrix4(groupFromCamera).y >= EYE_IN_GROUP.y) aboveEye++;
            }
        });
        assert.equal(aboveEye, 0, `${label}: every interior vertex is below the eye`);
        assert.ok(shellTop < horizonNdc(camera) - 0.02, `${label}: interior leaves the horizon clear`);
        release(camera);
    }

    // Turning in: up to CLEAR_LOCK (a ~50 m corner at camera.js's ratio) the
    // wheel and gloves stay clear of the horizon; the display never reaches
    // it, even at full lock. Only what is on screen counts. Both framings, at
    // desktop, laptop-window and phone aspects, across the FOV slider (its
    // narrow end zooms the wheel up towards the horizon).
    const onScreen = (camera, root) => {
        let top = -Infinity;
        root.traverseVisible(object => {
            if (!object.isMesh || isDepthOnly(object)) return;
            const positions = object.geometry.attributes.position;
            for (let i = 0; i < positions.count; i++) {
                vertex.fromBufferAttribute(positions, i).applyMatrix4(object.matrixWorld).project(camera);
                if (Math.abs(vertex.x) <= 1) top = Math.max(top, vertex.y);
            }
        });
        return top;
    };
    const lockViews = LOCK_FRAMES.flatMap(([framing, aspect]) => [
        ...SLIDER_FOVS.flatMap(fovH => [CLEAR_LOCK, -CLEAR_LOCK].map(steer => [framing, aspect, fovH, steer])),
        ...[onboardFovMin, DEFAULT_FOV_H, onboardFovMax].flatMap(fovH => [0.8, 1.2, wheelLock, -wheelLock]
            .map(steer => [framing, aspect, fovH, steer])),
    ]);
    for (const [framing, aspect, fovH, steer] of lockViews) {
        const camera = view(aspect, fovH, steer, framing);
        const label = `${tier} '${framing}' at ${aspect.toFixed(2)}:1, ${fovH}°, ${steer} rad of lock`;
        // The horizon sits above the frame's middle: the view is pitched down.
        const horizon = horizonNdc(camera);
        if (Math.abs(steer) <= CLEAR_LOCK) {
            let top = onScreen(camera, hands);
            wheelParts.children.forEach(part => {
                if (part !== wheelMesh('cockpit-wheel-body')) top = Math.max(top, onScreen(camera, part));
            });
            assert.ok(top < horizon + CLEAR_NDC, `${label}: wheel and gloves top out at ${top.toFixed(3)} (horizon ${horizon.toFixed(3)})`);
            // The shift paddles reach past the grips' top corners, so a turn
            // lifts their outboard ends highest (worst: 'close' at 2.16:1
            // near the slider's narrow end, 0.042 under).
            const paddles = onScreen(camera, wheelMesh('cockpit-wheel-body'));
            assert.ok(paddles < horizon + PADDLE_CLEAR_NDC, `${label}: the shift paddles top out at ${paddles.toFixed(3)} (horizon ${horizon.toFixed(3)})`);
        }
        const displayTop = onScreen(camera, cockpit.group.getObjectByName('cockpit-display'));
        assert.ok(displayTop < horizon + CLEAR_NDC, `${label}: the display tops out at ${displayTop.toFixed(3)}`);
        release(camera);
    }

    // Painter's order against true depth, from the lifted eye: without depth
    // testing a later draw (or a later part of a merge) covers anything drawn
    // before it, so nothing may be painted over a nearer wheel surface. The
    // grips are moulded round the shell's rolled sides and may paint over
    // that roll (a wrap, not an error); every other mismatch is a stray pixel
    // at a joint and stays under 0.1 % of the wheel.
    const wheelDraws = [];
    wheelParts.traverse(object => { if (object.isMesh) wheelDraws.push(object); });
    wheelDraws.sort((a, b) => a.renderOrder - b.renderOrder);
    const WRAP = 'cockpit-wheel-grips over cockpit-wheel-body';
    // Paddles over the shell's roll, grip tips over the face's corners and
    // the face over the thumb-rest domes (its flank notches) are joints
    // that must stay tight, not just rare.
    const JOINTS = ['cockpit-wheel-body over cockpit-wheel-body', 'cockpit-wheel-grips over cockpit-carbon-panel',
        'cockpit-carbon-panel over cockpit-wheel-grips'];
    for (const framing of ['close', 'full']) {
        for (const aspect of [16 / 9, 2.16]) {
            for (const steer of [0, 0.6, 1.2, -1.5]) {
                const camera = view(aspect, DEFAULT_FOV_H, steer, framing);
                const width = 640;
                const { covered, pairs } = painterErrors(wheelDraws, camera, width, Math.round(width / aspect));
                const label = `${tier} '${framing}' at ${aspect.toFixed(2)}:1, ${steer} rad`;
                const listed = [...pairs].map(([pair, count]) => `${pair}: ${count}`).join(', ');
                assert.ok(covered > 10000, `${label}: the wheel covers a measurable area`);
                for (const pair of JOINTS) {
                    assert.ok((pairs.get(pair) ?? 0) <= covered * 0.0002, `${label}: ${pair}; ${listed}`);
                }
                assert.ok((pairs.get(WRAP) ?? 0) <= covered * 0.005, `${label}: the grips only wrap the shell's side; ${listed}`);
                const stray = [...pairs].reduce((sum, [pair, count]) => sum + (pair === WRAP ? 0 : count), 0);
                assert.ok(stray <= covered * 0.001, `${label}: ${stray} of ${covered} px painted over a nearer surface; ${listed}`);
                release(camera);
            }
        }
    }
    // The flank notches clear the domes but not at the hero bezels' expense:
    // BOOST's and OT's rims (and contact shadows) stay 2 mm inside the face.
    {
        const heroOuter = 0.0155; // the hero bezel's outer radius (spec §3.2)
        const facePositions = panel.geometry.attributes.position;
        let closest = Infinity;
        for (let i = 0; i < facePositions.count; i++) {
            vertex.fromBufferAttribute(facePositions, i);
            if (Math.abs(vertex.x) < OVERTAKE_BUTTON.x) continue;
            closest = Math.min(closest, Math.hypot(Math.abs(vertex.x) - OVERTAKE_BUTTON.x, vertex.y - OVERTAKE_BUTTON.y) - heroOuter);
        }
        assert.ok(closest >= 0.002 - 1e-6, `${tier}: the face's edge comes ${(closest * 1000).toFixed(2)} mm from a hero bezel`);
    }
    // Back faces are culled, so a part wound inside out would show its far
    // side (or vanish): its nearest surface must be a front face everywhere.
    {
        const camera = view(16 / 9, DEFAULT_FOV_H, 0.3);
        for (const mesh of wheelDraws) {
            const count = insideOutPixels(mesh, camera, 640, 360);
            assert.ok(count <= 3, `${tier} ${mesh.name}: ${count} px show a back face nearest the eye`);
        }
        release(camera);
    }

    const resources = [...geometries, ...materials, ...textures];
    const counts = new Map(resources.map(resource => [resource, 0]));
    for (const resource of resources) {
        resource.addEventListener('dispose', () => counts.set(resource, counts.get(resource) + 1));
    }
    const explicitCamera = new THREE.PerspectiveCamera();
    cockpit.update({ camera: explicitCamera, hasModel: true }, 0);
    assert.equal(lightingCamera, explicitCamera, 'an explicit telemetry camera wins');

    cockpit.dispose();
    cockpit.dispose();
    assert.ok([...counts.values()].every(count => count === 1), 'every owned GPU resource disposed exactly once');
    assert.equal(cockpit.group.parent, null);
    // Late callbacks (a light rig that finishes loading) must not revive or
    // leak GPU state after teardown.
    assert.throws(() => cockpit.materials.get('carbon'), /after dispose/);
    assert.throws(() => cockpit.materials.tub(), /after dispose/);
    assert.throws(() => cockpit.materials.map('panel', panelMap), /after dispose/);
    cockpit.setLightRig({});
    assert.equal(cockpit.materials.lightRig, null, 'a disposed cockpit drops its light rig');
    updateMaterials({}, 0);
    cockpit.update({ aspect: 16 / 9, fov: 60 }, 0);
}

// A fake 2D canvas records paints: this tests the assembly with a canvas
// present (printed face, display scheduling, driver pose), not typography.
// Each package's own selftest owns its drawing details.
const labels = [];
const fonts = [];
const canvases = [];
const gradient = () => ({ addColorStop() {} });
const context = new Proxy({
    fillText(text) {
        labels.push(String(text));
        fonts.push(this.font);
    },
    measureText: text => ({ width: String(text).length * 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    createPattern: () => ({}),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
}, {
    get: (target, key) => key in target ? target[key] : () => {},
});
globalThis.document = {
    createElement: () => {
        const canvas = { width: 300, height: 150, getContext: () => context };
        canvases.push(canvas);
        return canvas;
    },
};
// The face's tier follows the device class, never lowPower: 'wide' prints
// every legend at twice the texels, 'compact' (phones, whose 'close' framing
// crops the lower third) keeps OT, N and the wordmark.
const EVERY_TIER = ['OT', 'N', 'Падок'];
const WIDE_ONLY = ['RADIO', 'BOOST', 'DRINK', 'RAIN', 'SM', 'PC', 'MARK', 'PL', 'STRAT', 'MULTI', 'MODE',
    'BB', '+', '−', 'PAGE', 'BB 57'];
for (const lowPower of [false, true]) {
    for (const panelTier of ['wide', 'compact']) {
        const label = `${lowPower ? 'low power' : 'desktop'} ${panelTier}`;
        labels.length = 0;
        fonts.length = 0;
        const wheel = createCockpitWheel({ lowPower, panelTier });
        const image = wheel.object.getObjectByName('cockpit-carbon-panel').material.map.image;
        assert.equal(image.width, 512 * PANEL_TIERS[panelTier], `${label}: face canvas width`);
        assert.ok(image.width <= TEXTURE_SIZE_BUDGET);
        for (const text of EVERY_TIER) assert.ok(labels.includes(text), `${label}: the face prints ${text}`);
        for (const text of WIDE_ONLY) {
            assert.equal(labels.includes(text), panelTier === 'wide', `${label}: ${text} is printed on the wide tier only`);
        }
        assert.ok(!labels.some(text => /F1|PADOK/i.test(text)), `${label}: the brand is „Падок", never F1`);
        // Legends at least 10 layout units (20 texels wide); compact OT and N at 14.
        for (const [index, text] of labels.entries()) {
            const size = Number(/(\d+)px/.exec(fonts[index])?.[1]);
            assert.ok(size >= 10, `${label}: ${text} at ${size}px`);
            if (panelTier === 'compact' && (text === 'OT' || text === 'N')) assert.equal(size, 14, `${label}: ${text}`);
        }
        wheel.dispose();
    }
}
for (const lowPower of [false, true]) {
    for (const panelTier of ['wide', 'compact']) {
        const cockpit = createCockpit({ lowPower, panelTier });
        const panelImage = cockpit.group.getObjectByName('cockpit-carbon-panel').material.map.image;
        assert.ok(canvases.includes(panelImage), 'the carbon face is printed on a canvas');
        assert.ok(Math.abs(panelImage.width / panelImage.height
            - (PANEL_BOUNDS.right - PANEL_BOUNDS.left) / (PANEL_BOUNDS.top - PANEL_BOUNDS.bottom)) < 1e-9,
        'square texels: the face canvas has the aspect of the area it covers');
        assert.equal(panelImage.width, 512 * PANEL_TIERS[panelTier], 'the cockpit passes its panel tier to the wheel');
        cockpit.dispose();
    }
}
for (const lowPower of [false, true]) {
    const cockpit = createCockpit({ lowPower });

    const display = cockpit.group.getObjectByName('cockpit-display');
    const displayMaps = new Set();
    display.traverse(object => { if (object.isMesh && object.material.map) displayMaps.add(object.material.map); });
    const versionOf = () => [...displayMaps].reduce((sum, texture) => sum + texture.version, 0);
    const frame = { speedKph: 127, gear: 3, rpm: 10500, aspect: 16 / 9, fov: 64, hasModel: true };
    cockpit.update(frame, 0.2);
    const version = versionOf();
    const driverPose = () => {
        const pose = [];
        cockpit.group.getObjectByName('cockpit-driver-forearms').traverse(object => {
            object.updateMatrix();
            pose.push(...object.matrix.elements);
        });
        return pose;
    };
    const previousPose = driverPose();
    cockpit.steeringWheel.rotation.z = 0.9;
    cockpit.update({ ...frame, speedKph: 128 }, 0.02);
    assert.notDeepEqual(driverPose(), previousPose, 'the driver follows the wheel every frame, whatever the display does');
    for (let step = 0; step < 10; step++) cockpit.update({ ...frame, speedKph: 150 + step }, 0.05);
    assert.ok(versionOf() > version, 'new telemetry reaches the display');
    cockpit.dispose();
}
delete globalThis.document;

// The wheel's moving parts (wheel.update, driven by cockpit.update): a shift
// paddle pulls on every gear change, and STRAT/MODE click to the gearbox and
// the weather. Only the moved vertex ranges upload.
for (const lowPower of [false, true]) {
    const tier = lowPower ? 'low power' : 'desktop';
    const materials = createCockpitMaterials({ lowPower });
    const rig = { wet: 0 };
    materials.setLightRig(rig);
    const wheel = createCockpitWheel({ lowPower, materials });
    const bodyPositions = wheel.object.getObjectByName('cockpit-wheel-body').geometry.attributes.position;
    const restBody = Float32Array.from(bodyPositions.array);
    /** Largest z travel of the shift paddles (left, right), and any other motion. */
    const travel = () => {
        const moved = { left: 0, right: 0, other: 0 };
        for (let i = 0; i < bodyPositions.count; i++) {
            const k = i * 3;
            const dz = bodyPositions.array[k + 2] - restBody[k + 2];
            if (bodyPositions.array[k] !== restBody[k] || bodyPositions.array[k + 1] !== restBody[k + 1]) moved.other++;
            if (dz === 0) continue;
            const [x, y, z] = [restBody[k], restBody[k + 1], restBody[k + 2]];
            if (z < -0.018 && y > 0.04) {
                moved[x > 0 ? 'right' : 'left'] = Math.max(moved[x > 0 ? 'right' : 'left'], dz);
            } else {
                moved.other++;
            }
        }
        return moved;
    };
    const near = (value, expected, label) => assert.ok(Math.abs(value - expected) < 1e-6, `${tier}: ${label} ${value} (expected ${expected})`);
    const run = (telemetry, seconds, step = 1 / 60) => {
        for (let time = 0; time < seconds - 1e-9; time += step) wheel.update(telemetry, step);
    };

    wheel.update({ gear: 3 }, 1 / 60);
    assert.deepEqual(travel(), { left: 0, right: 0, other: 0 }, `${tier}: the first gear seen moves nothing`);
    bodyPositions.clearUpdateRanges();
    run({ gear: 4 }, 0.06);
    let moved = travel();
    near(moved.right, 0.009, 'an upshift pulls the right paddle 9 mm (5 mm real)');
    assert.equal(moved.left + moved.other, 0, `${tier}: only the right paddle moves`);
    const uploaded = bodyPositions.updateRanges.reduce((sum, range) => sum + range.count, 0);
    assert.ok(uploaded > 0 && bodyPositions.updateRanges.every(range => range.count < bodyPositions.array.length / 4),
        `${tier}: the pull uploads its own vertex range, not the whole body`);
    run({ gear: 4 }, 0.16);
    assert.deepEqual(travel(), { left: 0, right: 0, other: 0 }, `${tier}: released by 200 ms, exactly at rest`);
    run({ gear: 3 }, 0.03);
    moved = travel();
    assert.ok(moved.left > 0.005 && moved.right === 0, `${tier}: a downshift pulls the left paddle (${moved.left})`);
    // A shift mid-pull restarts it from where the paddle is.
    run({ gear: 2 }, 0.06);
    near(travel().left, 0.009, 'a second downshift holds the left paddle in');
    run({ gear: 2 }, 0.3);
    // Reverse is a button, not a paddle; garbage never moves anything.
    for (const telemetry of [{ gear: 0 }, { gear: 2 }, { gear: NaN }, { gear: 2.5 }, { gear: -3 }, {}, null, undefined]) {
        wheel.update(telemetry, 1 / 30);
    }
    wheel.update({ gear: 2 }, NaN);
    wheel.update({ gear: 2 }, Infinity);
    assert.deepEqual(travel(), { left: 0, right: 0, other: 0 }, `${tier}: reverse and garbage leave the paddles still`);

    // No clutch paddles: behind the gloves and forearms they would never show.
    run({ gear: 2, launch: true }, 0.2);
    assert.deepEqual(travel(), { left: 0, right: 0, other: 0 }, `${tier}: the launch grid moves no paddle`);

    // Rotary pointers, about each knob's axis: STRAT one detent (27°) for the
    // manual box, MODE two (90°) towards harvest in the wet.
    const controls = wheel.object.getObjectByName('cockpit-wheel-controls').geometry.attributes.position;
    const pointerAngle = knobX => {
        let x = 0;
        let y = 0;
        let count = 0;
        for (let i = 0; i < controls.count; i++) {
            vertex.fromBufferAttribute(controls, i);
            if (Math.abs(vertex.z - 0.0474) > 1e-5 || Math.hypot(vertex.x - knobX, vertex.y + 0.066) > 0.016) continue;
            x += vertex.x;
            y += vertex.y;
            count++;
        }
        assert.equal(count, 6, `${tier}: one pointer on the knob at ${knobX}`);
        return THREE.MathUtils.radToDeg(Math.atan2(y / count + 0.066, x / count - knobX));
    };
    assert.ok(Math.abs(pointerAngle(-0.068) - 90) < 1e-3, `${tier}: STRAT rests on its middle detent`);
    run({ gear: 2, manual: true }, 0.1);
    assert.ok(Math.abs(pointerAngle(-0.068) - 63) < 1e-3, `${tier}: STRAT clicks one detent clockwise for the manual box`);
    rig.wet = 1;
    run({ gear: 2, manual: true }, 0.1);
    assert.ok(Math.abs(pointerAngle(0.068) - 144) < 1e-3, `${tier}: MODE clicks two detents towards harvest in the wet`);
    assert.ok(Math.abs(pointerAngle(0) - 90) < 1e-3, `${tier}: MULTI is not bound`);
    const alloyNormals = wheel.object.getObjectByName('cockpit-wheel-alloy').geometry.attributes.normal;
    for (let i = 0; i < alloyNormals.count; i++) {
        assert.ok(Math.abs(vertex.fromBufferAttribute(alloyNormals, i).length() - 1) < 1e-4, `${tier}: turned knobs keep unit normals`);
    }
    run({ gear: 2, manual: false }, 0.1);
    assert.ok(Math.abs(pointerAngle(-0.068) - 90) < 1e-3, `${tier}: STRAT clicks back for the automatic box`);
    // A paddle moves one gear: a jump means frames the wheel never saw (Game.js
    // updates it only onboard) or another car's drivetrain. It resyncs, the
    // paddles at rest and the rotaries shown as they are, with no pull or click.
    wheel.update({ gear: 3 }, 1 / 60);
    assert.ok(travel().right > 0, `${tier}: a one-gear shift pulls`);
    rig.wet = 0;
    bodyPositions.clearUpdateRanges();
    wheel.update({ gear: 6, manual: true }, 1 / 60);
    assert.deepEqual(travel(), { left: 0, right: 0, other: 0 }, `${tier}: a gear jump drops the pull at once`);
    assert.ok(bodyPositions.updateRanges.length > 0, `${tier}: and uploads the paddle back at rest`);
    assert.ok(Math.abs(pointerAngle(-0.068) - 63) < 1e-3 && Math.abs(pointerAngle(0.068) - 90) < 1e-3,
        `${tier}: a gear jump shows STRAT and MODE as they are, without a click`);
    run({ gear: 6, manual: true }, 0.3);
    assert.deepEqual(travel(), { left: 0, right: 0, other: 0 }, `${tier}: nothing moves after a resync`);
    assert.ok(Math.abs(pointerAngle(-0.068) - 63) < 1e-3, `${tier}: STRAT stays on the manual detent`);
    run({ gear: 5, manual: true }, 0.03);
    assert.ok(travel().left > 0.005, `${tier}: the next one-gear shift pulls again`);
    wheel.dispose();
    wheel.update({ gear: 5 }, 1 / 60);
    materials.dispose();

    // A wheel created mid-session shows the state as it is, without a click.
    const primed = createCockpitWheel({ lowPower });
    primed.update({ gear: 4, manual: true }, 1 / 60);
    const primedControls = primed.object.getObjectByName('cockpit-wheel-controls').geometry.attributes.position;
    let tipX = -Infinity;
    for (let i = 0; i < primedControls.count; i++) {
        vertex.fromBufferAttribute(primedControls, i);
        if (Math.abs(vertex.z - 0.0474) < 1e-5 && Math.hypot(vertex.x + 0.068, vertex.y + 0.066) < 0.016) tipX = Math.max(tipX, vertex.x);
    }
    assert.ok(tipX > -0.068, `${tier}: the STRAT pointer starts on the manual detent`);
    primed.dispose();
}

// Driver actions through cockpit.update (living cockpit §4.9): the actions
// run first; once Game feeds events the wheel's paddles follow them (one
// envelope with the finger, X21) and a bare gear change no longer pulls;
// without events the wheel keeps its own gear-diff trigger. setTearOff hands
// the visor's gesture to the actions, the tear-off and the driver.
for (const lowPower of [false, true]) {
    const tier = lowPower ? 'low power' : 'desktop';
    const order = [];
    let tearOffCall = null;
    let tearOffDisposed = 0;
    let factoryOptions = null;
    const cockpit = createCockpit({
        lowPower,
        tearOffFactory: options => {
            factoryOptions = options;
            return {
                update: (...args) => {
                    order.push('tearOff');
                    tearOffCall = { args, paddle: cockpit.actions.paddle[1] };
                },
                dispose: () => { tearOffDisposed++; },
            };
        },
    });
    assert.equal(factoryOptions.hands.hands, cockpit.group.getObjectByName('cockpit-driver-hands'), `${tier}: the tear-off gets the driver rig`);
    assert.equal(factoryOptions.materials, cockpit.materials);
    assert.equal(factoryOptions.lowPower, lowPower);
    assert.equal(cockpit.actions.buttons.length, COCKPIT_LAYOUT.buttons.length, 'one light level per layout button');
    const updateMaterials = cockpit.materials.update;
    cockpit.materials.update = (context, dt) => {
        order.push('materials');
        updateMaterials(context, dt);
    };
    const body = cockpit.group.getObjectByName('cockpit-wheel-body').geometry.attributes.position;
    const restBody = Float32Array.from(body.array);
    const paddleTravel = side => {
        let most = 0;
        for (let i = 0; i < body.count; i++) {
            const k = i * 3;
            if (restBody[k + 2] < -0.018 && restBody[k + 1] > 0.04 && Math.sign(restBody[k]) === side) most = Math.max(most, body.array[k + 2] - restBody[k + 2]);
        }
        return most;
    };
    const events = createCockpitEvents();
    const gesture = createGesture();
    cockpit.setTearOff(gesture);
    const frame = { events, time: 1, gear: 3, hasModel: true, aspect: 16 / 9, fov: 55, throttle: 1 };
    cockpit.update(frame, 1 / 60);
    Object.assign(frame, { time: 1.02, gear: 4 });
    cockpit.update(frame, 1 / 60);
    assert.equal(paddleTravel(1), 0, `${tier}: fed events, a gear change alone pulls nothing (the latch may have refused it)`);
    Object.assign(events.shift, { seq: 1, time: 1.03, dir: 1, fromGear: 3, load: 1 });
    for (const time of [1.03, 1.05, 1.1, 1.2, 1.26]) {
        frame.time = time;
        order.length = 0;
        cockpit.update(frame, 1 / 60);
        const pull = pullEnvelope(time - 1.03, 0, lowPower ? PULL_ENVELOPE.attackLowPower : PULL_ENVELOPE.attack);
        assert.ok(Math.abs(cockpit.actions.paddle[1] - pull) < 1e-6, `${tier}: the pull at ${((time - 1.03) * 1000).toFixed(0)} ms`);
        assert.ok(Math.abs(paddleTravel(1) - 0.009 * cockpit.actions.paddle[1]) < 1e-6,
            `${tier}: the blade rides the same envelope in the same frame (${paddleTravel(1)} vs ${0.009 * cockpit.actions.paddle[1]})`);
        assert.equal(cockpit.actions.digits[0], cockpit.actions.paddle[1], `${tier}: and so does the index finger`);
        assert.equal(tearOffCall.paddle, cockpit.actions.paddle[1], `${tier}: the actions ran before the tear-off`);
        assert.deepEqual(order, ['tearOff', 'materials'], `${tier}: the tear-off before the lighting pass`);
    }
    assert.equal(paddleTravel(1), 0, `${tier}: back at rest`);
    const [passedGesture, passedFrame, dt, camera] = tearOffCall.args;
    assert.ok(tearOffCall.args.length === 4 && passedGesture === gesture && passedFrame === frame && dt === 1 / 60 && camera === null,
        `${tier}: the tear-off gets (gesture, telemetry, dt, camera), no wheel angle`);
    // The left hand is at the visor: a downshift moves neither finger nor blade.
    gesture.active = true;
    Object.assign(events.shift, { seq: 2, time: 1.3, dir: -1 });
    frame.time = 1.33;
    cockpit.update(frame, 1 / 60);
    assert.equal(paddleTravel(-1), 0, `${tier}: no left pull during a tear-off`);
    assert.equal(cockpit.actions.digits[3], 0);
    gesture.active = false;
    cockpit.setTearOff(null);
    frame.time = 1.34;
    cockpit.update(frame, 1 / 60);
    assert.equal(tearOffCall.args[0], null, `${tier}: setTearOff(null) detaches the gesture`);
    cockpit.dispose();
    assert.equal(tearOffDisposed, 1, `${tier}: the tear-off is disposed with the cockpit`);

    // Without Game's events the wheel keeps its own trigger (today's path).
    const plain = createCockpit({ lowPower });
    const plainBody = plain.group.getObjectByName('cockpit-wheel-body').geometry.attributes.position;
    const plainRest = Float32Array.from(plainBody.array);
    plain.update({ gear: 3, hasModel: true }, 1 / 60);
    for (let i = 0; i < 4; i++) plain.update({ gear: 4, hasModel: true }, 1 / 60);
    let moved = 0;
    for (let i = 0; i < plainBody.count; i++) moved = Math.max(moved, plainBody.array[i * 3 + 2] - plainRest[i * 3 + 2]);
    assert.ok(moved > 0.008, `${tier}: without events an upshift still pulls the paddle (${moved})`);
    plain.dispose();
}

// Step 7 W2.1: Game builds the cockpit from its lazy chunk into the halo group
// and the wheel pivot it handed the camera, the TV director and the grade at
// construction. Built into them, the cockpit is the same scene graph as one
// that makes its own (names, kinds, draw order, layout, the wheel pivot hung
// first), the group keeps the pose the camera gave it, and dispose() takes it
// off its parent and empties it, as it does its own group.
{
    const signature = (root) => {
        const rows = [];
        root.traverse((object) => {
            if (object === root) return;
            const material = Array.isArray(object.material)
                ? object.material.map((entry) => entry.type).join('+')
                : object.material?.type ?? '';
            rows.push([
                object.parent === root ? '' : object.parent.name, object.name, object.type, object.renderOrder, object.visible,
                object.frustumCulled, material, object.geometry?.attributes?.position?.count ?? '',
                ...object.position.toArray(), ...object.scale.toArray(), ...object.quaternion.toArray(),
            ].join('|'));
        });
        return rows;
    };
    for (const options of [{ lowPower: false }, { lowPower: true, panelTier: 'compact' }, { lowPower: false, tearOffFactory: null }]) {
        const label = JSON.stringify(options);
        const camera = new THREE.PerspectiveCamera();
        const group = new THREE.Group();
        const steeringWheel = new THREE.Group();
        camera.add(group);
        group.position.set(0.01, -0.02, 0.03);
        group.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.1);
        const pose = [...group.position.toArray(), ...group.quaternion.toArray()];
        const own = createCockpit(options);
        const injected = createCockpit({ ...options, group, steeringWheel });
        assert.ok(injected.group === group && injected.steeringWheel === steeringWheel, `${label}: the cockpit is the groups it was handed`);
        assert.equal(group.name, own.group.name, `${label}: the halo group is named as a cockpit's own`);
        assert.equal(steeringWheel.name, own.steeringWheel.name, `${label}: so is the wheel pivot`);
        assert.ok(group.children[0] === steeringWheel && steeringWheel.parent === group, `${label}: the wheel pivot hangs first`);
        assert.equal(group.parent, camera, `${label}: the group stays where Game hung it`);
        assert.deepEqual([...group.position.toArray(), ...group.quaternion.toArray()], pose, `${label}: the group keeps the camera's pose`);
        assert.deepEqual(signature(group), signature(own.group), `${label}: the same scene graph as a cockpit's own groups`);
        injected.dispose();
        assert.ok(group.parent === null && group.children.length === 0, `${label}: dispose() takes the handed group off and empties it`);
        own.dispose();
    }
}

// Step 7 W2.1: the cockpit is a lazy chunk (cockpitChunk.js) and these are its
// own modules, the ones only it reaches. No other game module imports one
// statically: Rollup would fold it, and what it imports, back into the Game
// chunk. That holds for Game.js too once it fetches the chunk; until the INT
// wiring is in, today's Game.js still builds the cockpit itself and is the
// one exemption. With the wiring in, the list is also complete: the modules
// cockpitChunk.js reaches and Game.js's static graph does not are exactly
// these, so a new cockpit-only module has to join it (and GamePageTest's copy
// of it), and a module of it that Game reaches through any path fails here
// with that path. What the rest of the game reads from the cockpit and the
// visor is in cockpitShared.js, a leaf of the Game chunk.
{
    const GAME_DIR = new URL('../../resources/js/game/', import.meta.url);
    const read = (file) => readFileSync(new URL(file, GAME_DIR), 'utf8');
    const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
    const staticImports = (file) => [...code(read(file)).matchAll(/^\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?'(\.\/[^']+)'/gm)]
        .map((match) => match[1].slice(2));
    /** Every module the entry reaches through static imports, each mapped to the one it was first reached from. */
    const staticGraph = (entry) => {
        const from = new Map([[entry, null]]);
        const queue = [entry];
        while (queue.length > 0) {
            const file = queue.shift();
            for (const next of staticImports(file)) {
                if (!from.has(next)) {
                    from.set(next, file);
                    queue.push(next);
                }
            }
        }
        return from;
    };
    const CHUNK_OWN = ['cockpit.js', 'cockpitActions.js', 'cockpitDisplay.js', 'cockpitHands.js', 'cockpitLayout.js', 'cockpitLighting.js',
        'cockpitMaterials.js', 'cockpitShell.js', 'cockpitTearOff.js', 'cockpitWheel.js', 'visor.js', 'visorOverlay.js', 'visorTimeline.js'];
    const reached = staticGraph('cockpitChunk.js');
    for (const file of CHUNK_OWN) {
        assert.ok(reached.has(file), `cockpitChunk.js reaches ${file}`);
    }
    const wired = /\bimport\(\s*'\.\/cockpitChunk\.js'\s*\)/.test(code(read('Game.js')));
    if (wired) {
        const game = staticGraph('Game.js');
        // How Game.js reaches a module of its graph: Game.js → … → file.
        const route = (file) => {
            const hops = [];
            for (let at = file; typeof at === 'string'; at = game.get(at)) hops.unshift(at);
            return hops.join(' → ');
        };
        for (const file of CHUNK_OWN) {
            if (game.has(file)) {
                assert.fail(`the Game chunk reaches the cockpit chunk's ${file} statically: ${route(file)}`);
            }
        }
        const own = [...reached.keys()].filter((file) => file !== 'cockpitChunk.js' && !game.has(file)).sort();
        assert.deepEqual(own, [...CHUNK_OWN].sort(),
            'the modules only cockpitChunk.js reaches are CHUNK_OWN (a new one joins it and GamePageTest\'s list)');
    }
    const others = readdirSync(GAME_DIR).filter((file) => file.endsWith('.js') && !CHUNK_OWN.includes(file)
        && file !== 'cockpitChunk.js' && (wired || file !== 'Game.js'));
    for (const file of others) {
        const inward = staticImports(file).filter((target) => CHUNK_OWN.includes(target));
        assert.deepEqual(inward, [], `${file} imports the cockpit chunk's ${inward.join(', ')} statically`);
    }
    assert.deepEqual(staticImports('cockpitShared.js'), [], 'cockpitShared.js imports no game module (a leaf)');
    assert.match(read('cockpitShared.js'), /^import \* as THREE from 'three';$/m);
    const chunk = await import(new URL('cockpitChunk.js', GAME_DIR).href);
    assert.deepEqual(Object.keys(chunk).sort(), ['createCockpit', 'createVisor', 'createVisorOverlay', 'rasterizeWater'],
        'the chunk exports what Game builds from it');
    console.log(`  cockpit chunk: ${CHUNK_OWN.length} own modules behind cockpitChunk.js, none imported statically by the ${others.length} others`
        + (wired ? ', Game.js included (it fetches the chunk)' : '; Game.js exempt: it does not fetch the chunk yet (the INT wiring)'));
    // The three transition re-exports serve only a Game.js that imports from the old modules.
    const transition = ['cockpit.js', 'cockpitLighting.js', 'visor.js'].filter((file) => /^export \{ (?:WHEEL_FRAMINGS|setCoverageMask|VISOR_EVENTS)\b/m.test(read(file)));
    if (wired && transition.length > 0) {
        console.log(`  note: Game.js imports from cockpitShared.js now; delete the transition re-export of ${transition.join(', ')}`);
    }
}

// cockpit.update end to end, events fed, on TurboFan (lib/allocation-probe),
// in a probe module that imports only the cockpit: run from this file, the
// child carried this file's JIT context and read 65 or 81 B/frame for the
// same code. Without the lighting pass ('bare': the display, the actions,
// the wheel, the tear-off and hands at rest, the framing) nothing may be
// allocated; the whole update is held to a ceiling at rest and while the
// paddles move (X21). A reading over a gate is re-probed in a fresh process
// before it counts (one process's JIT can box a double for its whole run).
const allocation = {};
{
    const probe = fileURLToPath(new URL('./lib/cockpit-allocation-probe.mjs', import.meta.url));
    allocation.rest = probeAllocations(probe, 'rest', { atMost: COCKPIT_REST_ALLOCATION });
    allocation.bare = probeAllocations(probe, 'bare', { atMost: COCKPIT_BARE_ALLOCATION });
    allocation.anim = probeAllocations(probe, 'anim', { atMost: allocation.rest + COCKPIT_PULL_ALLOCATION });
    allocation.leak = probeAllocations(probe, 'leak');
    const { rest, bare, anim, leak } = allocation;
    assert.ok(leak - rest >= 24, `the probe sees one small object per frame (${(leak - rest).toFixed(1)} B)`);
    assert.ok(bare <= COCKPIT_BARE_ALLOCATION,
        `without the lighting pass cockpit.update allocates ${bare.toFixed(1)} B/frame at rest (ceiling ${COCKPIT_BARE_ALLOCATION})`);
    assert.ok(rest <= COCKPIT_REST_ALLOCATION,
        `cockpit.update allocates ${rest.toFixed(1)} B/frame at rest (ceiling ${COCKPIT_REST_ALLOCATION})`);
    assert.ok(anim - rest <= COCKPIT_PULL_ALLOCATION,
        `a moving paddle adds ${(anim - rest).toFixed(1)} B/frame (X21 ceiling ${COCKPIT_PULL_ALLOCATION})`);
}

assert.deepEqual(sliceOverruns, [], 'every module stays within its budget slice');

console.log(`  cockpit.update, events fed: ${allocation.rest.toFixed(1)} B/frame at rest `
    + `(without the lighting pass ${allocation.bare.toFixed(1)}), ${allocation.anim.toFixed(1)} with a shift every 13 frames`);
console.log('Cockpit: budgets (built and drawn at rest), K1 kinds, K3 grips, the layout contract, chassis-true framing from the lifted eye, telemetry pass-through, driver actions, the lazy chunk (built into handed groups, its boundary), allocation and disposal pass.');
