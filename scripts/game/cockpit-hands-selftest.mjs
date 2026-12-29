import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { CHASE_TUNING, onboardVerticalFov } from '../../resources/js/game/camera.js';
import { createCockpit } from '../../resources/js/game/cockpit.js';
import { DIGIT_FLEX_DEG } from '../../resources/js/game/cockpitActions.js';
import { DIGIT, createActionOutputs } from '../../resources/js/game/cockpitEvents.js';
import {
    ARM_RIG, DIGIT_ORDER, DIGIT_RIG, FREE_FIST_ORDER, GLOVE_COLOURWAY, GLOVE_COLOURWAYS, GLOVE_POSE, GLOVE_SHADOW,
    GRIP_CONTACT, GRIP_PROXY, THUMB_LEAN_UPLOAD, THUMB_RIG, buildLegacyGlove, createCockpitHands,
} from '../../resources/js/game/cockpitHands.js';
import { COCKPIT_OPENING, DESIGN_EYE_BODY, ONBOARD_EYE } from '../../resources/js/game/cockpitFraming.js';
import { COCKPIT_LAYOUT, THUMB_REACH } from '../../resources/js/game/cockpitLayout.js';
import { PALETTE, createCockpitMaterials } from '../../resources/js/game/cockpitMaterials.js';
import { BODY_TO_COCKPIT, SIDE_PAD } from '../../resources/js/game/cockpitShell.js';
import {
    REGRIP_ASIDE, TEAR_OFF_FILM, TEAR_OFF_KEYS, TEAR_OFF_LIGHT, TEAR_OFF_SMEAR, createTearOff, filmFlutterHz,
} from '../../resources/js/game/cockpitTearOff.js';
import { GRIP_ENVELOPE } from '../../resources/js/game/cockpitWheel.js';
import { TEAR_OFF, createGesture } from '../../resources/js/game/visorTimeline.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

/**
 * Allocation-probe chunks (frames). 'clean'/'leak': the steady timeline, one
 * tear-off stretched over 20,000 frames, so the gesture's start (cold code,
 * once per chunk) sits under the noise floor and a leak of one HeapNumber
 * every few frames shows. 'start': one whole tear-off per 2,000 frames, for
 * the start's cost.
 */
const PROBE = Object.freeze({
    clean: Object.freeze({ frames: 20000, warmup: 3, chunks: 5 }),
    leak: Object.freeze({ frames: 20000, warmup: 3, chunks: 5 }),
    start: Object.freeze({ frames: 2000, warmup: 10, chunks: 12 }),
});

// The allocation check re-runs this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    const probe = PROBE[process.argv[3]];
    reportAllocations(probeFrame(process.argv[3] === 'leak', probe.frames), probe);
    process.exit(0);
}

// Budget slice for hands + arms ([desktop, low power]). Living cockpit (plan
// v2 §7): room for the digits, the tear-off's free fist and its film; at most
// 4 of the 6 are drawn at rest (the fist and the film are hidden then).
// Ultra U2 GLOVES (plan v2 §6.3): desktop may rise to 10,500 inside the
// cockpit's total, for the free fist at the tear-off's facet-free detail
// (drawn only during the 1.12 s gesture); low power stays at 5,000.
const MESH_BUDGET = 6;
const MESH_DRAWN_AT_REST = 4;
const TRIANGLE_BUDGET = [10500, 5000];
// Uploads while the digits animate (bytes per frame, plan v2 §7).
const DIGIT_UPLOAD_BUDGET = [25 * 1024, 10 * 1024];
// A tear-off frame (the left arm, the film; the free fist is static) within
// the brief's 25 / 10 KB, and with the right digits animating at once within
// plan v2 §7's typical frame (31 / 21 KB).
const TEAR_OFF_UPLOAD_BUDGET = [25 * 1024, 10 * 1024];
/**
 * How far (cockpit-group m) across or down from the grip the fist may be once
 * it covers a quarter of its resting picture (cockpit-lighting-selftest's
 * overlap): the tub wall's shadow edge is centimetres wide. The regrip's
 * move aside ends in microns there, an abort's (a shorter way back, along
 * the car already under way) in ~1.2 mm at the closest views.
 */
const REGRIP_LEVEL = 0.002;
/**
 * Aborts checked against REGRIP_LEVEL at every framing: from the helmet (P2
 * on, where an abort is level-first), the return and the tuck (review 01.10).
 */
const ABORT_LEVEL_TIMES = [0.3, 0.5, 0.6, 0.66, 0.72, 0.78, 0.8, 0.84, 0.87];
const LIVING_UPLOAD_BUDGET = [31 * 1024, 21 * 1024];
const LOCK = ARM_RIG.lock;
// Painter's slots: the digits under the grips, the gloves, the tear-off's free
// fist over them, the arms over the hands their gauntlets hold, and the
// tear-off's film over all (TEAR_OFF_FILM: under the fist it would not show).
const DIGITS = 102.5;
const GLOVES = 106;
const FIST = 106.1;
const ARMS = 106.15;
const FILM = 106.2;
const SLOTS = [DIGITS, GLOVES, FIST, ARMS, FILM];
// The camera eye in the cockpit group, as cockpit.js derives it (group = body x Ry(π)).
const EYE = new THREE.Vector3(-ONBOARD_EYE.side, ONBOARD_EYE.lift, -ONBOARD_EYE.forward);
const overlay = () => new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, depthTest: false, depthWrite: false,
});

// ── What ships: the wheel framings cockpit.js computes ──────────────────────
// The onboard camera at onboardFovH (camera.js onboardVerticalFov); the 'full'
// framing widens screens beyond 16:9 (Hor+).
const onboardFovV = (aspect, framing = 'close') => onboardVerticalFov(CHASE_TUNING.onboardFovH, aspect, framing === 'full');
const FRAMINGS = (() => {
    const cockpit = createCockpit();
    const { group, steeringWheel } = cockpit;
    // 'close' (the phones' default): 16:9 desktop, an 812x375 phone in
    // landscape, a 4:3 tablet. 'full' (the laptops' default): 16:9, a 2.1:1
    // laptop, 16:10. The whole wheel shows more of the gauntlets and sleeves.
    const framings = [
        ...[16 / 9, 812 / 375, 4 / 3].map(aspect => ['close', aspect]),
        ...[16 / 9, 1536 / 730, 1440 / 900].map(aspect => ['full', aspect]),
    ].map(([framing, aspect]) => {
        const fov = onboardFovV(aspect, framing);
        cockpit.update({ aspect, fov, framing }, 1 / 60);
        assert.ok(steeringWheel.scale.x === steeringWheel.scale.y && steeringWheel.scale.y === steeringWheel.scale.z,
            'the wheel is scaled uniformly');
        return Object.freeze({
            framing, aspect, fov, scale: steeringWheel.scale.x, y: steeringWheel.position.y, z: steeringWheel.position.z,
        });
    });
    const hands = group.getObjectByName('cockpit-driver-hands');
    const forearms = group.getObjectByName('cockpit-driver-forearms');
    assert.equal(hands.parent, steeringWheel, 'the gloves turn with the wheel');
    assert.equal(forearms.parent, steeringWheel.parent, 'the arms frame shares the wheel\'s parent');
    // The arms' painter's slot is theirs alone: equal renderOrders fall back
    // to object depth, which would decide by mesh origins.
    group.traverse(object => {
        if (object.isMesh && !/^driver-(left|right)-forearm$/.test(object.name)) {
            assert.notEqual(object.renderOrder, ARMS, `${object.name} shares the arms' slot`);
        }
    });
    cockpit.dispose();
    return framings;
})();

// ── The pose honours the grip contract (K3) ─────────────────────────────────
assert.deepEqual([...GRIP_PROXY.thumbRest], [...GRIP_ENVELOPE.thumbRest], 'thumb rest agrees with the wheel');
assert.equal(GRIP_PROXY.frontZ, GRIP_ENVELOPE.frontZ);
assert.equal(GRIP_PROXY.backZ, GRIP_ENVELOPE.backZ);
assert.equal(GRIP_PROXY.thumbRestFrontZ, GRIP_ENVELOPE.thumbRestFrontZ);
assert.ok(GRIP_PROXY.outerX <= GRIP_ENVELOPE.outerX, 'the contact proxy stays inside the grip envelope');
assert.ok(GRIP_PROXY.innerX >= GRIP_ENVELOPE.innerX[0] && GRIP_PROXY.innerX <= GRIP_ENVELOPE.innerX[1]);
assert.ok(LOCK >= CHASE_TUNING.wheelLock, 'the arms reach every wheel angle the camera can set');
// The sleeve meets the glove beside the lower grip, outside the wheel body.
assert.ok(GLOVE_POSE.wrist[0] > 0.21 && GLOVE_POSE.wrist[1] < -0.07, 'wrists remain beside the lower grips');

const curveOf = points => new THREE.CatmullRomCurve3(points.map(point => new THREE.Vector3(...point)));
const radiusAt = (radius, u) => {
    const profile = Array.isArray(radius[0]) ? radius : [[0, radius[0]], [1, radius[1]]];
    for (let i = 1; i < profile.length; i++) {
        if (u <= profile[i][0]) {
            const s = (u - profile[i - 1][0]) / (profile[i][0] - profile[i - 1][0]);
            return profile[i - 1][1] + (profile[i][1] - profile[i - 1][1]) * s;
        }
    }
    return profile[profile.length - 1][1];
};
// Where the eye loses a point behind the grip's solid box (slab test on the segment).
const hiddenByGrip = (eye, point) => {
    const min = [GRIP_PROXY.innerX, GRIP_PROXY.bottomY, GRIP_PROXY.backZ];
    const max = [GRIP_PROXY.outerX, GRIP_PROXY.topY, GRIP_PROXY.frontZ];
    const from = eye.toArray();
    const to = point.toArray();
    let enter = 0;
    let exit = 0.999;
    for (let axis = 0; axis < 3; axis++) {
        const delta = to[axis] - from[axis];
        if (Math.abs(delta) < 1e-12) {
            if (from[axis] < min[axis] || from[axis] > max[axis]) return false;
            continue;
        }
        let a = (min[axis] - from[axis]) / delta;
        let b = (max[axis] - from[axis]) / delta;
        if (a > b) [a, b] = [b, a];
        enter = Math.max(enter, a);
        exit = Math.min(exit, b);
    }
    return enter < exit;
};
// The eye in the right glove's wheel-local frame, for every shipped framing.
// The left glove mirrors the right, so the right-hand checks also run from the
// mirrored eye (the left hand as seen from the right eye).
const localEyes = FRAMINGS.flatMap(({ scale, y, z }) => [1, -1].map(sign => new THREE.Vector3(
    sign * EYE.x / scale, (EYE.y - y) / scale, (EYE.z - z) / scale)));

GLOVE_POSE.fingers.forEach((finger, index) => {
    const curve = curveOf(finger.points);
    const root = GLOVE_POSE.digitRoot;
    for (let i = 0; i <= 40; i++) {
        const u = i / 40;
        const point = curve.getPointAt(u);
        const radius = radiusAt(finger.radius, u);
        // Past its static root (under the body's knuckle edge) no finger
        // centreline lies across the grip's face: a digit there would paint
        // under the grip. The index's root crosses the face's top on its way
        // to the paddle (GLOVE_POSE v2).
        if (u >= root) {
            assert.ok(!(point.z > GRIP_PROXY.frontZ && point.x < GRIP_PROXY.outerX - radius),
                `finger ${index}: centreline past its root stays outside the grip's face band`);
        }
        for (const eye of localEyes) {
            assert.ok(!hiddenByGrip(eye, point), `finger ${index} ends before it goes behind the grip`);
        }
    }
});
{
    const thumb = GLOVE_POSE.thumb;
    const tip = new THREE.Vector3(...thumb.points[thumb.points.length - 1]);
    const tipRadius = radiusAt(thumb.radius, 1);
    const rest = new THREE.Vector3(...GRIP_PROXY.thumbRest);
    assert.ok(Math.hypot(tip.x - rest.x, tip.y - rest.y) < 0.01, 'thumb tip over the thumb rest');
    assert.ok(Math.abs(tip.z - tipRadius - GRIP_PROXY.thumbRestFrontZ) < 0.004, 'thumb pad rests on the thumb rest');
}
for (const seam of GLOVE_POSE.seams) assert.ok(2 * seam.half >= 0.0026, 'no sub-pixel seams or folds');
assert.deepEqual(GLOVE_POSE.seams.slice(0, 2).map(({ path }) => [...new Set(path.map(([, a]) => a))]), Object.values(GLOVE_POSE.knit).map(edge => [edge]),
    'the first two seams run along the edges of the knit');
{
    // Proportions at GLOVE_POSE's ~1.36 wheel-local metres per real metre:
    // finger diameters within the brief's ~20-22 mm (18-23), the knuckle
    // row's outer edges pinned round what is authored (82 mm; the brief's
    // 85-90 is an open item, review 01.10), so neither drifts unnoticed.
    const REAL = 1.36;
    const fingers = GLOVE_POSE.fingers;
    for (const [index, finger] of fingers.entries()) {
        const across = 2 * finger.radius[0] / REAL * 1000;
        assert.ok(across >= 18 && across <= 23, `finger ${index} is ${across.toFixed(1)} mm across`);
    }
    const [little, index] = [fingers[0], fingers[fingers.length - 1]];
    const breadth = (index.points[0][1] + index.radius[0] - little.points[0][1] + little.radius[0]) / REAL * 1000;
    assert.ok(breadth >= 80 && breadth <= 90, `the knuckle row is ${breadth.toFixed(1)} mm across`);
}
{
    // GLOVE_POSE v2: the back of the hand turns out and towards the eye
    // (from the web end to the knuckle end of each slice, turned to +z),
    // and the palm lies on the grip.
    for (const [y, ex, ez, kx, kz, back, front] of GLOVE_POSE.body.slice(1)) {
        const along = new THREE.Vector3(kx - ex, 0, kz - ez).normalize();
        const facing = new THREE.Vector3(-along.z, 0, along.x);
        const middle = new THREE.Vector3((ex + kx) / 2, y, (ez + kz) / 2);
        assert.ok(facing.x >= 0 && facing.z > 0.5, `the back of the hand at y ${y} faces out and back (${facing.toArray().map(v => v.toFixed(2))})`);
        for (const eye of localEyes) {
            const view = eye.clone().sub(middle.clone().addScaledVector(facing, back)).normalize();
            assert.ok(facing.dot(view) > 0.35, `the back of the hand at y ${y} is seen, not edge-on (${facing.dot(view).toFixed(2)})`);
        }
        const palm = (ez + kz) / 2 - front;
        assert.ok(palm > GRIP_PROXY.frontZ - 0.004 && palm < GRIP_PROXY.frontZ + 0.02, `the palm lies on the grip's front at y ${y} (${palm.toFixed(3)})`);
    }
}

// ── Colourways ──────────────────────────────────────────────────────────────
// The cockpit shares the world's exposure: a glove darker than the rubber it
// holds disappears into the wheel. Colours are sRGB hex, compared in linear.
const luminance = hex => {
    const color = new THREE.Color(hex);
    return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
};
const gripLuminance = luminance(PALETTE.wheel.grip);
/** Who wears each colour of a set: the gloves, the arms (gauntlet and suit cuff), or both. */
const WORN_BY = Object.freeze({
    fabric: ['driver-racing-gloves'], chevron: ['driver-racing-gloves'],
    palm: ['driver-racing-gloves', 'driver-left-forearm', 'driver-right-forearm'],
    cuff: ['driver-left-forearm', 'driver-right-forearm'], trim: ['driver-left-forearm', 'driver-right-forearm'],
});
assert.deepEqual(Object.keys(GLOVE_COLOURWAYS).sort(), ['blueGrey', 'graphite', 'ivory'], 'the three sets the owner picks from');
assert.ok(GLOVE_COLOURWAYS[GLOVE_COLOURWAY], 'the default colourway exists');
for (const [name, colours] of Object.entries(GLOVE_COLOURWAYS)) {
    assert.deepEqual(Object.keys(colours).sort(), Object.keys(WORN_BY).sort(),
        `${name}: a colourway names exactly the albedos the driver wears`);
    assert.ok(luminance(colours.fabric) >= 1.5 * gripLuminance, `${name}: fabric reads against the grips`);
    assert.ok(luminance(colours.palm) >= 1.2 * gripLuminance, `${name}: the palm reads against the grip it covers`);
}
assert.throws(() => createCockpitHands({ colourway: 'chrome', material: new THREE.MeshBasicMaterial() }));

/** True when some vertex is `hex` times a grey occlusion (its channel ratios match). */
const paints = (geometry, hex) => {
    const albedo = new THREE.Color(hex);
    const { color } = geometry.attributes;
    for (let i = 0; i < color.count; i++) {
        const k = color.getX(i) / albedo.r;
        if (k > 0 && Math.abs(color.getY(i) - k * albedo.g) < 1e-5 && Math.abs(color.getZ(i) - k * albedo.b) < 1e-5) return true;
    }
    return false;
};

// ── Geometry, budgets, materials ────────────────────────────────────────────
const triangleCount = geometry => (geometry.index?.count ?? geometry.attributes.position.count) / 3;
const sliceReport = [];
let desktopTriangles = 0;
for (const lowPower of [false, true]) {
    for (const colourway of Object.keys(GLOVE_COLOURWAYS)) {
        const material = overlay();
        const driver = createCockpitHands({ lowPower, material, colourway });
        // The tear-off's film is part of the slice (a private material here).
        const tearOff = createTearOff({ hands: driver, lowPower });
        let meshes = 0;
        let drawn = 0;
        let triangles = 0;
        for (const root of [driver.hands, driver.forearms]) root.traverseVisible(object => { if (object.isMesh) drawn++; });
        for (const root of [driver.hands, driver.forearms]) {
            root.traverse(object => {
                if (!object.isMesh) {
                    assert.equal(object.renderOrder, 0, `${object.name}: groups keep renderOrder 0`);
                    return;
                }
                meshes++;
                triangles += triangleCount(object.geometry);
                if (object === tearOff.film) return;
                assert.equal(object.material, material, 'an explicit material overrides the material set');
                assert.equal(object.castShadow, false);
                assert.equal(object.frustumCulled, false, 'camera-space appendages stay visible near screen edges');
                assert.ok(SLOTS.includes(object.renderOrder), `${object.name}: painter's slot`);
                const { position, normal, color } = object.geometry.attributes;
                assert.ok(color && normal, 'albedo x occlusion in vertex colours, normals for the light pass');
                assert.ok(object.geometry.index, `${object.name}: indexed, so shared vertices are lit once`);
                for (const attribute of Object.values(object.geometry.attributes)) {
                    assert.ok(attribute.array.every(Number.isFinite), `${object.name}: finite vertex data`);
                }
                const n = new THREE.Vector3();
                for (let i = 0; i < normal.count; i++) {
                    assert.ok(Math.abs(n.fromBufferAttribute(normal, i).length() - 1) < 1e-3, 'unit normals');
                }
                // Front faces point outwards (back-face culling keeps the far side off screen).
                const a = new THREE.Vector3();
                const b = new THREE.Vector3();
                const c = new THREE.Vector3();
                const face = new THREE.Vector3();
                const smooth = new THREE.Vector3();
                let checked = 0;
                let outward = 0;
                const index = object.geometry.index;
                for (let t = 0; t < triangleCount(object.geometry); t++) {
                    const ids = [0, 1, 2].map(k => index ? index.getX(t * 3 + k) : t * 3 + k);
                    a.fromBufferAttribute(position, ids[0]);
                    b.fromBufferAttribute(position, ids[1]);
                    c.fromBufferAttribute(position, ids[2]);
                    face.subVectors(c, b).cross(a.clone().sub(b));
                    if (face.lengthSq() < 1e-16) continue;
                    smooth.set(0, 0, 0);
                    for (const id of ids) smooth.add(n.fromBufferAttribute(normal, id));
                    checked++;
                    if (face.dot(smooth) > 0) outward++;
                }
                assert.ok(outward / checked > 0.995, `${object.name}: ${checked - outward} of ${checked} faces inside out`);
            });
        }
        const tier = lowPower ? 'low power' : 'desktop';
        assert.ok(meshes <= MESH_BUDGET, `${tier}: ${meshes} hand/arm draws exceed ${MESH_BUDGET}`);
        assert.ok(drawn <= MESH_DRAWN_AT_REST, `${tier}: ${drawn} hand/arm meshes drawn at rest exceed ${MESH_DRAWN_AT_REST}`);
        assert.equal(meshes, 6, `${tier}: gloves, digits, two arms, the free fist and the film`);
        assert.ok(triangles <= TRIANGLE_BUDGET[Number(lowPower)],
            `${tier}: ${triangles} hand/arm triangles exceed ${TRIANGLE_BUDGET[Number(lowPower)]}`);
        if (!lowPower) desktopTriangles = triangles;
        else assert.ok(triangles < desktopTriangles * 0.75, 'phones get materially less geometry');

        const gloves = driver.hands.getObjectByName('driver-racing-gloves');
        for (const [key, hex] of Object.entries(GLOVE_COLOURWAYS[colourway])) {
            for (const name of WORN_BY[key]) {
                const wearer = driver.hands.getObjectByName(name) ?? driver.forearms.getObjectByName(name);
                assert.ok(paints(wearer.geometry, hex), `${colourway} ${tier}: ${name} paints ${key}`);
            }
        }
        // Re-indexing shares vertices inside each part (lowPower lights per vertex).
        assert.ok(gloves.geometry.attributes.position.count < triangleCount(gloves.geometry) * 3 / 2.5,
            `${tier}: ${gloves.geometry.attributes.position.count} glove vertices for ${triangleCount(gloves.geometry)} triangles`);
        // The glove stays inside the framing the cockpit selftest checks.
        gloves.geometry.computeBoundingBox();
        const box = gloves.geometry.boundingBox;
        assert.ok(box.min.y >= -0.1265 && Math.max(-box.min.x, box.max.x) <= 0.3, 'gloves fit the wheel framing');
        const digitMesh = driver.hands.getObjectByName('driver-digits');
        digitMesh.geometry.computeBoundingBox();
        const digitBox = digitMesh.geometry.boundingBox;
        assert.ok(digitBox.min.y >= -0.1265 && Math.max(-digitBox.min.x, digitBox.max.x) <= 0.3, 'digits fit the wheel framing');
        if (colourway === GLOVE_COLOURWAY) sliceReport.push(`${tier}: ${meshes} meshes (${drawn} drawn at rest), ${triangles} triangles`);
        tearOff.dispose();
        driver.dispose();
        material.dispose();
    }
}

// A shared material set: gloves are 'fabric', sleeves 'suit', and the lighting
// pass learns where the gloves cast their shadow; a private set is owned.
{
    const materials = createCockpitMaterials();
    const proxies = [];
    const shared = Object.create(materials);
    shared.setHandShadowProxy = (proxy, frame = null) => {
        proxies.push([proxy, frame]);
        materials.setHandShadowProxy(proxy, frame);
    };
    const driver = createCockpitHands({ materials: shared });
    const fabric = materials.get('fabric');
    for (const root of [driver.hands, driver.forearms]) {
        root.traverse(object => {
            if (!object.isMesh) return;
            const kind = object === driver.freeFist ? 'fabricFree' : /forearm/.test(object.name) ? 'suit' : 'fabric';
            assert.equal(object.material, materials.get(kind), `${object.name} wears '${kind}' (the free fist has its own smear and light placement)`);
        });
    }
    assert.deepEqual(proxies, [[GLOVE_SHADOW, driver.hands]], 'the gloves declare their shadow in hand space');
    const centre = new THREE.Vector3(...GLOVE_SHADOW.center);
    // The body's slices over the hand (not the heel inside the gauntlet) and the knuckles.
    const held = [...GLOVE_POSE.body.slice(1).flatMap(([y, ex, ez, kx, kz]) => [[ex, y, ez], [kx, y, kz]]),
        ...GLOVE_POSE.fingers.map(finger => finger.points[0])];
    for (const point of held) {
        const q = new THREE.Vector3(...point).sub(centre).divide(new THREE.Vector3(...GLOVE_SHADOW.radii));
        assert.ok(q.length() < 1, `the shadow ellipsoid holds the back, palm and knuckles (${point.map(v => v.toFixed(3))}: ${q.length().toFixed(2)})`);
    }
    driver.dispose();
    assert.deepEqual(proxies.at(-1), [null, null], 'disposed hands restore the default proxy');
    assert.equal(materials.get('fabric'), fabric, 'the shared set outlives the hands');
    materials.dispose();

    const own = createCockpitHands();
    const privateMaterial = own.hands.getObjectByName('driver-racing-gloves').material;
    let privateDisposals = 0;
    privateMaterial.addEventListener('dispose', () => privateDisposals++);
    own.dispose();
    assert.equal(privateDisposals, 1, 'a private material set is released with the hands');
}

// ── Arms: rig, contact, lengths, painter's order ────────────────────────────
function rig(options, frameMode) {
    const material = overlay();
    const driver = createCockpitHands({ ...options, material });
    const group = new THREE.Group();
    const wheel = new THREE.Group();
    group.add(wheel);
    wheel.add(driver.hands);
    group.add(driver.forearms);
    const frame = ({ scale, y, z }) => {
        wheel.scale.setScalar(scale);
        wheel.position.set(0, y, z);
        if (frameMode === 'copy') {
            driver.forearms.position.copy(wheel.position);
            driver.forearms.scale.copy(wheel.scale);
        }
    };
    return { driver, group, wheel, material, frame };
}

/** True when a group-space point lies inside the onboard camera's frustum. */
const inFrame = (camera, point) => {
    const ndc = point.clone().project(camera);
    return point.clone().applyMatrix4(camera.matrixWorldInverse).z < -camera.near
        && Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1;
};

const pose = { shoulder: new THREE.Vector3(), elbow: new THREE.Vector3(), wrist: new THREE.Vector3() };
const world = new THREE.Vector3();
const toWorld = (object, local) => object.localToWorld(local.clone());
for (const lowPower of [false, true]) {
    // 'copy' is today's cockpit.js (arms frame = wheel position/scale); 'identity'
    // is an arms frame left at the group origin: both must hold.
    for (const frameMode of ['copy', 'identity']) {
        const { driver, group, wheel, material, frame } = rig({ lowPower }, frameMode);
        for (const framing of FRAMINGS) {
            frame(framing);
            // The chassis-locked view: camera.js pitches it onboardPitch down.
            const camera = new THREE.PerspectiveCamera(framing.fov, framing.aspect, 0.01, 100);
            camera.position.copy(EYE);
            camera.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -CHASE_TUNING.onboardPitch);
            camera.updateMatrixWorld(true);
            let lengths = null;
            for (const angle of [0, -0.8, 0.8, -LOCK, LOCK, NaN, Infinity]) {
                for (const gLat of [0, 38, -38]) {
                    const steer = Number.isFinite(angle) ? angle : 0;
                    wheel.rotation.z = steer;
                    driver.update(angle, { gLat, gLong: -gLat }, 1 / 60);
                    group.updateMatrixWorld(true);
                    for (const side of ['left', 'right']) {
                        const sign = side === 'left' ? -1 : 1;
                        const arm = driver.forearms.getObjectByName(`driver-${side}-forearm`);
                        const wrist = driver.hands.getObjectByName(`driver-${side}-wrist`);
                        driver.getArmPose(side, pose);
                        lengths ??= [pose.upperLength, pose.foreLength];
                        assert.equal(pose.upperLength, lengths[0], 'upper arm length is constant over steering');
                        assert.equal(pose.foreLength, lengths[1], 'forearm length is constant over steering');
                        const contact = wrist.getWorldPosition(world.clone());
                        const sleeveEnd = toWorld(arm, new THREE.Vector3(0, pose.foreLength, 0));
                        assert.ok(contact.distanceTo(sleeveEnd) < 1e-6, `no floating wrist at steering ${steer}`);
                        const elbow = toWorld(driver.forearms, pose.elbow);
                        const shoulder = toWorld(driver.forearms, pose.shoulder);
                        assert.ok(elbow.distanceTo(toWorld(arm, new THREE.Vector3())) < 1e-6, 'the forearm hinges at the elbow');
                        assert.ok(Math.abs(pose.elbow.distanceTo(pose.wrist) - pose.foreLength) < 1e-6, 'rigid forearm');
                        assert.ok(Math.abs(pose.shoulder.distanceTo(pose.elbow) - pose.upperLength) < 1e-6,
                            'the swayed shoulder stays within reach over the whole lock');
                        assert.ok(elbow.y < contact.y, `elbow below the wrist at steering ${steer}`);
                        if (steer === 0) assert.ok(sign * (elbow.x - shoulder.x) > 0, 'resting elbows bend outwards');
                        // An elbow in view must lead into an upper arm that leaves the frame.
                        if (inFrame(camera, elbow)) {
                            assert.ok(!inFrame(camera, shoulder),
                                `${framing.framing} ${framing.aspect.toFixed(2)}:1 ${side} at ${steer}: the upper arm ends on screen`);
                        }

                        // Upper-arm vertices lie on the shoulder-elbow segment (within the sleeve radius).
                        const positions = arm.geometry.attributes.position;
                        const axis = elbow.clone().sub(shoulder);
                        const maxRadius = Math.max(...ARM_RIG.upperRadius.map(([, r]) => r)) * framing.scale;
                        const vertex = new THREE.Vector3();
                        for (let i = positions.count - 1; i >= positions.count - (lowPower ? 20 : 36); i--) {
                            arm.localToWorld(vertex.fromBufferAttribute(positions, i));
                            const t = THREE.MathUtils.clamp(vertex.clone().sub(shoulder).dot(axis) / axis.lengthSq(), 0, 1);
                            const distance = vertex.distanceTo(shoulder.clone().addScaledVector(axis, t));
                            assert.ok(distance < maxRadius * 1.01, 'upper arm follows its bone');
                        }

                        // Painter's order: one slot at every lock, so an arm never pops over or under the wheel.
                        assert.equal(arm.renderOrder, ARMS);
                    }
                }
            }
            // The whole lock stays within reach: the rest pose is bent, full lock nearly straight.
            wheel.rotation.z = 0;
            driver.update(0, {}, 0);
            driver.getArmPose('right', pose);
            const bent = pose.shoulder.distanceTo(pose.wrist) / (pose.upperLength + pose.foreLength);
            assert.ok(bent > 0.55 && bent < 0.9, `resting elbow is bent (${bent.toFixed(2)})`);
        }

        // Turning the wheel re-orients the forearm (the cockpit selftest relies on this).
        frame(FRAMINGS[0]);
        wheel.rotation.z = 0;
        driver.update(0, {}, 0);
        const sleeve = driver.forearms.getObjectByName('driver-left-forearm');
        const before = sleeve.quaternion.clone();
        wheel.rotation.z = 0.7;
        driver.update(0.7, {}, 0.04);
        assert.ok(sleeve.quaternion.angleTo(before) > 0.1, 'the forearm follows the wheel');
        driver.dispose();
        material.dispose();
    }
}

// ── Shoulder sway, empty telemetry, uploads ─────────────────────────────────
{
    const { driver, wheel, material, frame } = rig({}, 'copy');
    frame(FRAMINGS[0]);
    driver.update();
    driver.update(0, undefined, undefined);
    driver.update(0, null, NaN);
    driver.update(0, { gLat: NaN, gLong: Infinity }, 1 / 60);
    driver.update(0, {}, 0);
    const rest = driver.getArmPose('right', {
        shoulder: new THREE.Vector3(), elbow: new THREE.Vector3(), wrist: new THREE.Vector3(),
    });
    const restShoulder = rest.shoulder.clone();
    const restLengths = [rest.upperLength, rest.foreLength];
    for (let i = 0; i < 240; i++) driver.update(0, { gLat: 40, gLong: -50 }, 1 / 60);
    driver.getArmPose('right', pose);
    const moved = pose.shoulder.clone().sub(restShoulder).multiplyScalar(wheel.scale.x);
    assert.ok(moved.x > 0.01 && moved.x <= ARM_RIG.swayLimit + 1e-9, 'a left turn throws the shoulders right');
    assert.ok(moved.z < -0.01 && moved.z >= -ARM_RIG.swayLimit - 1e-9, 'braking throws the shoulders forward');
    assert.ok(Math.abs(moved.y) < 1e-9);

    // Re-framing under load sizes the arms exactly as at rest.
    frame(FRAMINGS[1]);
    driver.update(0, { gLat: 40, gLong: -50 }, 1 / 60);
    frame(FRAMINGS[0]);
    driver.update(0, { gLat: 40, gLong: -50 }, 1 / 60);
    driver.getArmPose('right', pose);
    assert.deepEqual([pose.upperLength, pose.foreLength], restLengths, 'arm lengths do not depend on the G load');

    // With the sway at its cap, both arms still reach the whole lock.
    for (const framing of FRAMINGS) {
        frame(framing);
        for (const [gLat, gLong] of [[90, -90], [-90, 90], [90, 90], [-90, -90]]) {
            for (const steer of [-LOCK, LOCK]) {
                wheel.rotation.z = steer;
                for (let i = 0; i < 120; i++) driver.update(steer, { gLat, gLong }, 1 / 60);
                for (const side of ['left', 'right']) {
                    driver.getArmPose(side, pose);
                    assert.ok(Math.abs(pose.shoulder.distanceTo(pose.elbow) - pose.upperLength) < 1e-6,
                        `${side} upper arm reaches the swayed shoulder at ${steer} (${gLat}, ${gLong})`);
                }
            }
        }
    }
    frame(FRAMINGS[0]);
    wheel.rotation.z = 0;
    for (let i = 0; i < 240; i++) driver.update(0, { gLat: 40, gLong: -50 }, 1 / 60);

    // Uploads: nothing while the pose holds still, both arms' buffers once it moves.
    const arm = driver.forearms.getObjectByName('driver-right-forearm');
    const { position, normal } = arm.geometry.attributes;
    let version = position.version;
    driver.update(0, { gLat: 40, gLong: -50 }, 1 / 60);
    driver.update(0, { gLat: 40, gLong: -50 }, 1 / 60);
    assert.equal(position.version, version, 'a still pose uploads nothing');
    wheel.rotation.z = 0.3;
    driver.update(0.3, { gLat: 40, gLong: -50 }, 1 / 60);
    assert.ok(position.version > version && normal.version > 0, 'a moving pose re-sends the arm');
    assert.equal(position.usage, THREE.DynamicDrawUsage);
    assert.equal(position.updateRanges.length, 0, 'whole buffers: update ranges would allocate per upload');
    version = position.version;
    frame({ scale: 1.1, y: -0.2, z: FRAMINGS[0].z });
    driver.update(0.3, {}, 1 / 60);
    assert.ok(position.version > version, 'a re-framed arm is re-sent');

    // Disposal: every geometry once, the shared material never, the rig detached.
    const geometries = new Set();
    for (const root of [driver.hands, driver.forearms]) root.traverse(object => object.isMesh && geometries.add(object.geometry));
    const disposals = new Map([...geometries].map(geometry => [geometry, 0]));
    for (const geometry of geometries) geometry.addEventListener('dispose', () => disposals.set(geometry, disposals.get(geometry) + 1));
    let materialDisposals = 0;
    material.addEventListener('dispose', () => materialDisposals++);
    driver.dispose();
    driver.dispose();
    driver.update(0.8, {}, 1 / 60);
    assert.equal(geometries.size, 5, 'gloves, digits, the free fist and two arms');
    assert.ok([...disposals.values()].every(count => count === 1), 'owned geometries are released once');
    assert.equal(materialDisposals, 0, 'the shared material stays with the cockpit');
    assert.equal(driver.hands.parent, null);
    assert.equal(driver.forearms.parent, null);
    material.dispose();
}

// ── Off-screen arms: no draw and no upload, never culled while in view ──────
// Mounted as camera.js poses the cockpit: a child of the view camera, pitched
// by onboardPitch, the eye ONBOARD_EYE from the design eye. A twin hung from a
// plain group (no camera, so no culling) gives every arm's true pose.
{
    const PITCH = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), CHASE_TUNING.onboardPitch);
    const HEAD = [[0, 0, 0], [0.03, 0, 0], [-0.03, -0.03, 0], [0, 0.03, 0.03], [0, -0.03, -0.03]];
    const TURNS = [0, 0.14, -0.14];
    const tmp = new THREE.Vector3();
    const place = (group, head, yaw) => {
        group.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw).multiply(PITCH);
        group.position.set(ONBOARD_EYE.side + head[0], -ONBOARD_EYE.lift + head[1], ONBOARD_EYE.forward + head[2])
            .applyQuaternion(group.quaternion);
    };
    const armsOf = cockpit => ['left', 'right'].map(name => cockpit.group.getObjectByName(`driver-${name}-forearm`));
    // Invisible for certain: one frustum plane has every vertex outside it.
    const offScreen = (mesh, frustum) => {
        mesh.updateWorldMatrix(true, false);
        const positions = mesh.geometry.attributes.position;
        return frustum.planes.some(plane => {
            for (let i = 0; i < positions.count; i++) {
                if (plane.distanceToPoint(tmp.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld)) >= 0) return false;
            }
            return true;
        });
    };
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const culled = createCockpit({ lowPower });
        const twin = createCockpit({ lowPower });
        const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.045, 2000);
        camera.add(culled.group);
        new THREE.Group().add(twin.group);
        const frustum = new THREE.Frustum();
        let hidden = 0;
        let shown = 0;
        for (const [framing, aspect] of [['close', 16 / 9], ['close', 812 / 375], ['full', 16 / 9], ['full', 1536 / 730]]) {
            const telemetry = { aspect, fov: onboardFovV(aspect, framing), hasModel: true, gLat: 0, gLong: 0, framing };
            camera.fov = telemetry.fov;
            camera.aspect = aspect;
            camera.updateProjectionMatrix();
            camera.updateMatrixWorld(true);
            frustum.setFromProjectionMatrix(camera.projectionMatrix);

            // Both cockpits see the same frames, so their shoulder sway agrees.
            const step = (head, yaw, angle, frame) => {
                for (const cockpit of [culled, twin]) {
                    place(cockpit.group, head, yaw);
                    cockpit.steeringWheel.rotation.z = angle;
                    cockpit.update(frame, 1 / 60);
                }
            };
            // In 'close' both resting arms hang below the frame: no draw, and
            // the shoulder sway re-sends nothing while they stay there. 'full'
            // is meant to show the gauntlets at the bottom corners.
            for (let i = 0; i < 30; i++) step(HEAD[0], 0, 0, telemetry);
            const arms = armsOf(culled);
            if (framing === 'close') {
                assert.ok(arms.every(arm => !arm.visible), `${tier} ${aspect.toFixed(2)}: resting arms are culled`);
                const versions = arms.map(arm => arm.geometry.attributes.position.version);
                for (let i = 0; i < 30; i++) step(HEAD[0], 0, 0, { ...telemetry, gLat: 30 * Math.sin(i), gLong: -40 });
                assert.deepEqual(arms.map(arm => arm.geometry.attributes.position.version), versions,
                    `${tier}: a culled arm's sway uploads nothing`);
            }

            for (const head of HEAD) {
                for (const yaw of TURNS) {
                    for (let angle = -LOCK; angle <= LOCK + 1e-9; angle += LOCK / 8) {
                        step(head, yaw, angle, { ...telemetry, gLat: 12, gLong: -20 });
                        const truth = armsOf(twin);
                        armsOf(culled).forEach((arm, side) => {
                            const where = `${tier} ${framing} ${aspect.toFixed(2)} head ${head} yaw ${yaw} lock ${angle.toFixed(2)} ${arm.name}`;
                            if (!arm.visible) {
                                hidden++;
                                assert.ok(offScreen(truth[side], frustum), `${where}: culled while on screen`);
                                return;
                            }
                            shown++;
                            // A pose solved while culled is written exactly as if never culled.
                            assert.deepEqual(arm.geometry.attributes.position.array, truth[side].geometry.attributes.position.array, where);
                            assert.deepEqual(arm.geometry.attributes.normal.array, truth[side].geometry.attributes.normal.array, where);
                            assert.ok(arm.position.equals(truth[side].position) && arm.quaternion.equals(truth[side].quaternion), where);
                        });
                    }
                }
            }
        }
        assert.ok(hidden > 0 && shown > 0, `${tier}: arms are culled at rest and drawn over the wheel (${hidden} hidden, ${shown} shown)`);
        culled.dispose();
        twin.dispose();
    }
}

// ── Living cockpit: the shipped view matrix (plan v2 X16) ──────────────────
// FOVs [70, 75, 90, 105] (the slider ends and both styles' defaults) at
// 16:9, 21:9, 4:3 and an 812x375 phone, in 'full' and 'close'. Pixel sizes
// are CSS pixels at 1x.
const FOVS = [CHASE_TUNING.onboardFovMin, CHASE_TUNING.onboardFovH, CHASE_TUNING.onboardFovPilot, CHASE_TUNING.onboardFovMax];
assert.deepEqual(FOVS, [70, 75, 90, 105], 'the FOV matrix follows camera.js');
const SCREENS = [[16 / 9, 1920, 1080], [21 / 9, 2520, 1080], [4 / 3, 1440, 1080], [812 / 375, 812, 375]];
const VIEW_MATRIX = SCREENS.flatMap(screen => ['full', 'close'].flatMap(framing => FOVS.map(fovH => ({ screen, framing, fovH }))));
const PITCH = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), CHASE_TUNING.onboardPitch);
const livingReport = [];

/**
 * A shipped cockpit (cockpit.js) with the tear-off, hung from its view camera
 * the way camera.js poses it: the chassis-locked group at the design eye,
 * pitched onboardPitch, the camera ONBOARD_EYE away from it.
 */
function mountCockpit(lowPower) {
    let driver = null;
    let tearOff = null;
    const cockpit = createCockpit({
        lowPower,
        tearOffFactory: options => {
            driver = options.hands;
            tearOff = createTearOff(options);
            return tearOff;
        },
    });
    assert.ok(driver && tearOff, 'cockpit.js builds the tear-off on the hands');
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.045, 2000);
    camera.add(cockpit.group);
    cockpit.group.quaternion.copy(PITCH);
    cockpit.group.position.set(ONBOARD_EYE.side, -ONBOARD_EYE.lift, ONBOARD_EYE.forward).applyQuaternion(PITCH);
    const gesture = createGesture();
    cockpit.setTearOff(gesture);
    const telemetry = { aspect: 16 / 9, fov: 60, framing: 'full', hasModel: true, speedMs: 60 };
    const view = ({ screen: [aspect], framing, fovH }) => {
        telemetry.aspect = aspect;
        telemetry.framing = framing;
        telemetry.fov = onboardVerticalFov(fovH, aspect, framing === 'full');
        camera.fov = telemetry.fov;
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
        return telemetry;
    };
    const step = (dt = 1 / 60) => {
        cockpit.update(telemetry, dt);
        camera.updateMatrixWorld(true);
    };
    return { cockpit, driver, tearOff, camera, gesture, telemetry, view, step };
}

/**
 * Painter's-order raster of `entries` ({geometry, matrix, order, doubleSided,
 * flip?}) in `roi` [x0, y0, x1, y1] of a W x H screen: the index of the last
 * entry drawn over each pixel centre, or -1. Entries at or above `maxOrder`
 * are skipped. Back faces are culled like three's FrontSide. `tones` takes
 * the luminance of the entry's vertex colours there.
 */
function rasterIds(entries, camera, W, H, roi, maxOrder = Infinity, tones = null) {
    const [x0, y0, x1, y1] = roi;
    const w = x1 - x0;
    const ids = new Int16Array(w * (y1 - y0)).fill(-1);
    const modelView = new THREE.Matrix4();
    const v = new THREE.Vector3();
    entries.forEach((entry, id) => {
        if (entry.order >= maxOrder) return;
        const { geometry } = entry;
        const position = geometry.attributes.position;
        const index = geometry.index;
        modelView.multiplyMatrices(camera.matrixWorldInverse, entry.matrix);
        const mirrored = entry.matrix.determinant() < 0;
        const sx = new Float64Array(position.count);
        const sy = new Float64Array(position.count);
        const depth = new Float64Array(position.count);
        for (let i = 0; i < position.count; i++) {
            v.fromBufferAttribute(position, i).applyMatrix4(modelView);
            depth[i] = -v.z;
            v.applyMatrix4(camera.projectionMatrix);
            sx[i] = (v.x + 1) * 0.5 * W;
            sy[i] = (1 - v.y) * 0.5 * H;
        }
        const count = index ? index.count : position.count;
        const start = geometry.drawRange.start;
        const end = Math.min(count, start + geometry.drawRange.count);
        const { color } = geometry.attributes;
        const toneOf = i => (color ? 0.2126 * color.getX(i) + 0.7152 * color.getY(i) + 0.0722 * color.getZ(i) : 0);
        for (let t = start; t < end; t += 3) {
            const a = index ? index.getX(t) : t;
            const b = index ? index.getX(t + 1) : t + 1;
            const c = index ? index.getX(t + 2) : t + 2;
            if (depth[a] < camera.near || depth[b] < camera.near || depth[c] < camera.near) continue;
            const area = (sx[b] - sx[a]) * (sy[c] - sy[a]) - (sx[c] - sx[a]) * (sy[b] - sy[a]);
            // Screen y runs down: a front face (anticlockwise in NDC) has a negative area.
            if (area === 0 || (!entry.doubleSided && (area < 0) === mirrored)) continue;
            const minX = Math.max(x0, Math.floor(Math.min(sx[a], sx[b], sx[c])));
            const maxX = Math.min(x1 - 1, Math.ceil(Math.max(sx[a], sx[b], sx[c])));
            const minY = Math.max(y0, Math.floor(Math.min(sy[a], sy[b], sy[c])));
            const maxY = Math.min(y1 - 1, Math.ceil(Math.max(sy[a], sy[b], sy[c])));
            for (let y = minY; y <= maxY; y++) {
                const py = y + 0.5;
                for (let x = minX; x <= maxX; x++) {
                    const px = x + 0.5;
                    const w0 = (sx[b] - px) * (sy[c] - py) - (sx[c] - px) * (sy[b] - py);
                    const w1 = (sx[c] - px) * (sy[a] - py) - (sx[a] - px) * (sy[c] - py);
                    const w2 = (sx[a] - px) * (sy[b] - py) - (sx[b] - px) * (sy[a] - py);
                    if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) {
                        ids[(y - y0) * w + (x - x0)] = id;
                        if (tones) tones[(y - y0) * w + (x - x0)] = (w0 * toneOf(a) + w1 * toneOf(b) + w2 * toneOf(c)) / (w0 + w1 + w2);
                    }
                }
            }
        }
    });
    return ids;
}

/** True when every triangle of `mesh` lies wholly outside one plane of the camera's frustum. */
function offScreen(mesh, camera, frustum, geometry = mesh.geometry) {
    frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const position = geometry.attributes.position;
    const index = geometry.index;
    const world = Array.from({ length: position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld));
    const count = index ? index.count : position.count;
    for (let t = 0; t < count; t += 3) {
        const ids = [0, 1, 2].map(k => (index ? index.getX(t + k) : t + k));
        if (!frustum.planes.some(plane => ids.every(id => plane.distanceToPoint(world[id]) < 0))) return false;
    }
    return true;
}

/**
 * Bytes `run()` sends to the GPU from the meshes under `roots`: every
 * vertex attribute whose version moved goes whole (no update ranges).
 */
function sentBytes(roots, run) {
    const attributes = new Map();
    for (const root of roots) {
        root.traverse(object => {
            if (!object.isMesh) return;
            for (const attribute of Object.values(object.geometry.attributes)) attributes.set(attribute, attribute.version);
        });
    }
    run();
    let bytes = 0;
    for (const [attribute, version] of attributes) {
        if (attribute.version !== version) {
            assert.equal(attribute.updateRanges.length, 0, 'whole buffers: update ranges would allocate per upload');
            bytes += attribute.array.byteLength;
        }
    }
    return bytes;
}

/**
 * The fist's picture on a 320 px wide screen of `aspect` (rasterIds: >= 0
 * where it is drawn), as coarse as cockpit-lighting-selftest's tear-off view.
 */
function regripPicture(fist, camera, aspect) {
    const W = 320;
    const H = Math.round(W / aspect);
    const doubleSided = fist.material.side === THREE.DoubleSide;
    return rasterIds([{ geometry: fist.geometry, matrix: fist.matrixWorld, order: 0, doubleSided }], camera, W, H, [0, 0, W, H]);
}

/** True when some vertex of `mesh` is inside the frustum (in front of the near plane). */
function onScreen(mesh, camera) {
    const position = mesh.geometry.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
        const depth = -v.clone().applyMatrix4(camera.matrixWorldInverse).z;
        v.project(camera);
        if (depth > camera.near && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1) return true;
    }
    return false;
}

// ── Digits: their own draw, split cleanly by hand ───────────────────────────
for (const lowPower of [false, true]) {
    const tier = lowPower ? 'low power' : 'desktop';
    const material = overlay();
    const driver = createCockpitHands({ lowPower, material });
    const gloves = driver.hands.getObjectByName('driver-racing-gloves');
    const digits = driver.hands.getObjectByName('driver-digits');
    assert.ok(DIGIT_ORDER > 100 && DIGIT_ORDER < 103, 'digits paint over the wheel body (100) and under the grips (103)');
    assert.equal(digits.renderOrder, DIGITS);
    assert.equal(digits.material, gloves.material, 'digits wear the glove fabric (no new material)');
    assert.equal(digits.parent, driver.hands, 'digits turn with the wheel');
    assert.equal(driver.freeFist.renderOrder, FIST);
    assert.equal(FREE_FIST_ORDER, FIST);
    assert.equal(driver.freeFist.parent, driver.forearms, 'the free fist hangs in the arms frame');
    assert.equal(driver.freeFist.visible, false, 'the free fist is hidden at rest');
    assert.equal(driver.freeFist.matrixAutoUpdate, false, 'the tear-off sets the free fist\'s matrix');
    // Left hand first: each hand's indices reference its own vertices only, and
    // the counted left share is exactly the left hand's.
    for (const [mesh, left] of [[gloves, driver.leftIndexCount], [digits, driver.leftDigitIndexCount]]) {
        const { index } = mesh.geometry;
        const x = mesh.geometry.attributes.position;
        let counted = 0;
        for (let i = 0; i < index.count; i++) {
            const side = Math.sign(x.getX(index.getX(i)));
            assert.equal(side, i < left ? -1 : 1, `${tier} ${mesh.name}: index ${i} belongs to the ${i < left ? 'left' : 'right'} hand`);
            if (side < 0) counted++;
        }
        assert.equal(counted, left, `${tier} ${mesh.name}: the counted left range`);
        assert.ok(left > 0 && left < index.count && left % 3 === 0);
    }
    // The free fist is the whole authored left glove, at its own detail.
    const legacy = buildLegacyGlove(-1, { lowPower, fist: true });
    assert.deepEqual(driver.freeFist.geometry.attributes.position.array, legacy.attributes.position.array, `${tier}: the free fist is the legacy left glove`);
    assert.deepEqual(driver.freeFist.geometry.index.array, legacy.index.array);
    legacy.dispose();
    driver.dispose();
    material.dispose();
}
assert.ok(GLOVE_POSE.digitReach >= 0.012 && GLOVE_POSE.digitReach <= 0.02, 'digits run on behind the grip (12-20 mm)');
assert.ok(GLOVE_POSE.digits.every(index => index >= 1 && index <= 3), 'ring, middle and index move; the little finger stays');

// ── Digits: rest is the authored pose, a flex curls round the grip ──────────
{
    const vertex = new THREE.Vector3();
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const material = overlay();
        const driver = createCockpitHands({ lowPower, material });
        const digits = driver.hands.getObjectByName('driver-digits');
        const gloves = driver.hands.getObjectByName('driver-racing-gloves');
        const { position, normal } = digits.geometry.attributes;
        const rest = Float32Array.from(position.array);
        const restNormals = Float32Array.from(normal.array);
        const gloveRest = Float32Array.from(gloves.geometry.attributes.position.array);
        const actions = createActionOutputs(COCKPIT_LAYOUT.buttons.length);
        for (const attribute of [position, normal, gloves.geometry.attributes.position]) {
            assert.equal(attribute.usage, THREE.DynamicDrawUsage, `${tier}: whole-attribute uploads`);
        }
        // At rest nothing is written or sent, with or without actions.
        const versions = () => [position.version, normal.version, gloves.geometry.attributes.position.version];
        const before = versions();
        for (let i = 0; i < 5; i++) driver.update(0, {}, 1 / 60, null, i % 2 ? actions : null);
        assert.deepEqual(versions(), before, `${tier}: zero writes and uploads at rest`);

        // Each digit entry moves its own slice only.
        const moved = (a, b) => {
            let count = 0;
            for (let i = 0; i < a.length; i += 3) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) count++;
            return count;
        };
        let sliceVertices = 0;
        for (const entry of Object.values(DIGIT)) {
            actions.digits.fill(0);
            actions.digits[entry] = 1;
            driver.update(0, {}, 1 / 60, null, actions);
            const changed = moved(rest, position.array);
            assert.ok(changed > 0, `${tier}: digit ${entry} flexes`);
            sliceVertices = Math.max(sliceVertices, changed);
            // Its vertices move to one side of the wheel only.
            const side = entry >= DIGIT.L_INDEX ? -1 : 1;
            for (let i = 0; i < position.count; i++) {
                if (position.array[i * 3] !== rest[i * 3] || position.array[i * 3 + 2] !== rest[i * 3 + 2]) {
                    assert.equal(Math.sign(rest[i * 3]), side, `${tier}: digit ${entry} moves its own hand`);
                }
            }
        }
        assert.ok(sliceVertices < position.count / 5, `${tier}: one digit rewrites one slice (${sliceVertices} of ${position.count})`);
        assert.deepEqual(gloves.geometry.attributes.position.array, gloveRest, `${tier}: digits never touch the glove`);

        // Full flex: the tips curl in and back round the grip; nothing sinks
        // into the grip deeper than it rests (GRIP_PROXY less 1 mm of fabric).
        actions.digits.fill(1);
        driver.update(0, {}, 1 / 60, null, actions);
        const depthIn = (x, y, z) => Math.min(Math.abs(x) - GRIP_CONTACT.innerX, GRIP_CONTACT.outerX - Math.abs(x),
            y - GRIP_CONTACT.bottomY, GRIP_CONTACT.topY - y, z - GRIP_CONTACT.backZ, GRIP_CONTACT.frontZ - z);
        let restInside = 0;
        let deepest = 0;
        let largest = 0;
        for (let i = 0; i < position.count; i++) {
            const k = i * 3;
            const restDepth = Math.max(0, depthIn(rest[k], rest[k + 1], rest[k + 2]));
            if (restDepth > 0) restInside++;
            deepest = Math.max(deepest, restDepth);
            assert.ok(depthIn(position.array[k], position.array[k + 1], position.array[k + 2]) <= restDepth + 1e-6,
                `${tier}: a flexed digit vertex sinks into the grip deeper than it rests`);
            largest = Math.max(largest, Math.hypot(position.array[k] - rest[k], position.array[k + 1] - rest[k + 1], position.array[k + 2] - rest[k + 2]));
            vertex.fromArray(normal.array, k);
            assert.ok(Math.abs(vertex.length() - 1) < 1e-4, `${tier}: flexed normals stay unit`);
        }
        assert.ok(largest > 0.008 && largest < 0.03, `${tier}: a full flex moves a digit ${(largest * 1000).toFixed(1)} mm`);
        if (!lowPower) {
            livingReport.push(`digits: full flex moves up to ${(largest * 1000).toFixed(1)} mm; the authored rest has ${restInside} vertices up to ${(deepest * 1000).toFixed(1)} mm inside GRIP_PROXY less 1 mm, and no flex goes deeper`);
        }
        const inward = { innerX: 1, outerX: -1, bottomY: 1, topY: -1, backZ: 1, frontZ: -1 };
        for (const [key, value] of Object.entries(GRIP_CONTACT)) {
            assert.ok(Math.abs(value - (GRIP_PROXY[key] + inward[key] * 0.001)) < 1e-12, `GRIP_CONTACT.${key} is GRIP_PROXY shrunk by 1 mm`);
        }
        // The curl: each hand's digit tips (their last rings, behind the grip's
        // flank in GLOVE_POSE v2) close in round the grip. Curling a finger
        // that points back moves its tip a little forward too (its arc,
        // r(1 - cos θ)), but a curl, not a swing towards the eye: the inward
        // move dominates (measured 3%; a swing would be most of it). The
        // picture check below keeps every flexed digit pixel off the bare wheel.
        for (const side of [-1, 1]) {
            let dx = 0;
            let dz = 0;
            let tips = 0;
            for (let i = 0; i < position.count; i++) {
                const k = i * 3;
                if (Math.sign(rest[k]) !== side || rest[k + 2] > 0.02) continue;
                dx += side * (position.array[k] - rest[k]);
                dz += position.array[k + 2] - rest[k + 2];
                tips++;
            }
            assert.ok(tips > 0 && dx < 0 && dz < -0.1 * dx,
                `${tier}: the ${side < 0 ? 'left' : 'right'} digit tips curl in ${(-dx / tips * 1000).toFixed(1)} mm and forward ${(dz / tips * 1000).toFixed(2)} mm on average`);
        }
        // Full flex angles are cockpitActions' (16° index, 20° clutch fingers).
        assert.deepEqual([...DIGIT_FLEX_DEG], [16, 20, 20, 16, 20, 20]);

        // An animating frame sends the digits' two attributes whole, within budget.
        const bytes = (position.array.byteLength + normal.array.byteLength);
        assert.ok(bytes <= DIGIT_UPLOAD_BUDGET[Number(lowPower)], `${tier}: ${bytes} B per animated digit frame`);
        assert.equal(position.updateRanges.length, 0, 'whole buffers: update ranges would allocate per upload');
        if (!lowPower) livingReport.push(`digits: ${position.count} vertices, ${(bytes / 1024).toFixed(1)} KB per animated frame`);

        // A change within DIGIT_RIG.epsilon writes nothing; back to 0 is the authored pose, bit for bit.
        let version = position.version;
        actions.digits.fill(1 - DIGIT_RIG.epsilon / 2);
        driver.update(0, {}, 1 / 60, null, actions);
        assert.equal(position.version, version, `${tier}: a sub-epsilon change uploads nothing`);
        actions.digits.fill(0);
        driver.update(0, {}, 1 / 60, null, actions);
        assert.ok(position.version > version);
        assert.deepEqual(position.array, rest, `${tier}: rest is the authored pose`);
        assert.deepEqual(normal.array, restNormals, `${tier}: rest normals are the authored ones`);
        version = position.version;
        driver.update(0, {}, 1 / 60, null, actions);
        assert.equal(position.version, version, `${tier}: and it stays put`);

        // While the tear-off runs, the left hand's digits (and thumb) rest (plan X10).
        const gesture = createGesture();
        gesture.active = true;
        actions.digits.fill(1);
        driver.update(0, {}, 1 / 60, null, actions, gesture);
        for (let i = 0; i < position.count; i++) {
            if (rest[i * 3] < 0) assert.equal(position.array[i * 3], rest[i * 3], `${tier}: the left digits rest during a tear-off`);
        }
        assert.ok(moved(rest, position.array) > 0, `${tier}: the right digits still move`);
        driver.dispose();
        material.dispose();
    }
}

// ── Digits in the picture: the authored glove at rest, never over the bare shell
// Painter's-order rasters from the view camera at every shipped framing. At
// rest the gloves and digits cover exactly the pixels the authored glove
// draw covers (within 1 px): the digits' roots in front of the grip stay in
// the glove, the rest paints under the grips, the run-on hides behind them.
// At full flex no visible digit pixel lies over the wheel body.
{
    const near = (mask, w, h, x, y) => {
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                const X = x + dx;
                const Y = y + dy;
                if (X >= 0 && Y >= 0 && X < w && Y < h && mask[Y * w + X]) return true;
            }
        }
        return false;
    };
    let worstRest = 0;
    let checked = 0;
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const rig = mountCockpit(lowPower);
        const legacy = [-1, 1].map(side => buildLegacyGlove(side, { lowPower }));
        const actions = createActionOutputs(COCKPIT_LAYOUT.buttons.length);
        for (const entry of VIEW_MATRIX) {
            const [, W, H] = entry.screen;
            const label = `${tier} '${entry.framing}' ${entry.screen[0].toFixed(2)}:1 ${entry.fovH}°`;
            rig.view(entry);
            rig.step();
            const drawn = [];
            rig.cockpit.group.traverseVisible(object => {
                if (object.isMesh && object.material.colorWrite !== false) drawn.push(object);
            });
            drawn.sort((a, b) => a.renderOrder - b.renderOrder);
            const entries = drawn.map(object => ({
                name: object.name, order: object.renderOrder, geometry: object.geometry, matrix: object.matrixWorld,
                doubleSided: object.material.side === THREE.DoubleSide,
            }));
            const gloves = rig.driver.hands.getObjectByName('driver-racing-gloves');
            const legacyEntries = entries.filter(e => e.name !== 'driver-digits' && e.name !== 'driver-racing-gloves')
                .concat(legacy.map(geometry => ({ name: 'legacy', order: GLOVES, geometry, matrix: gloves.matrixWorld, doubleSided: false })));
            legacyEntries.sort((a, b) => a.order - b.order);
            // The region round each hand's digits.
            const digits = rig.driver.hands.getObjectByName('driver-digits');
            const glove = entries.findIndex(e => e.name === 'driver-racing-gloves');
            const digit = entries.findIndex(e => e.name === 'driver-digits');
            const body = entries.findIndex(e => e.name === 'cockpit-wheel-body');
            const v = new THREE.Vector3();
            const dp = digits.geometry.attributes.position;
            let twitch = 0;
            for (const side of [-1, 1]) {
                let [bx0, by0, bx1, by1] = [Infinity, Infinity, -Infinity, -Infinity];
                for (let i = 0; i < dp.count; i++) {
                    if (Math.sign(dp.getX(i)) !== side) continue;
                    v.fromBufferAttribute(dp, i).applyMatrix4(digits.matrixWorld).project(rig.camera);
                    const x = (v.x + 1) * 0.5 * W;
                    const y = (1 - v.y) * 0.5 * H;
                    bx0 = Math.min(bx0, x);
                    bx1 = Math.max(bx1, x);
                    by0 = Math.min(by0, y);
                    by1 = Math.max(by1, y);
                }
                const roi = [Math.max(0, Math.floor(bx0) - 24), Math.max(0, Math.floor(by0) - 24),
                    Math.min(W, Math.ceil(bx1) + 24), Math.min(H, Math.ceil(by1) + 24)];
                if (roi[2] <= roi[0] || roi[3] <= roi[1]) continue;
                const w = roi[2] - roi[0];
                const h = roi[3] - roi[1];
                actions.digits.fill(0);
                rig.driver.update(rig.cockpit.steeringWheel.rotation.z, rig.telemetry, 1 / 60, rig.camera, actions);
                const now = rasterIds(entries, rig.camera, W, H, roi);
                const then = rasterIds(legacyEntries, rig.camera, W, H, roi);
                const shown = new Uint8Array(w * h);
                const shownThen = new Uint8Array(w * h);
                for (let i = 0; i < w * h; i++) {
                    shown[i] = now[i] === glove || now[i] === digit ? 1 : 0;
                    shownThen[i] = legacyEntries[then[i]]?.name === 'legacy' ? 1 : 0;
                }
                let off = 0;
                for (let y = 0; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                        if (shown[y * w + x] && !near(shownThen, w, h, x, y)) off++;
                        if (shownThen[y * w + x] && !near(shown, w, h, x, y)) off++;
                    }
                }
                worstRest = Math.max(worstRest, off);
                assert.equal(off, 0, `${label}: ${off} glove pixels differ from the authored glove by more than 1 px at rest`);

                // Full flex, every digit: no visible digit pixel over the bare wheel body.
                actions.digits.fill(1);
                rig.driver.update(rig.cockpit.steeringWheel.rotation.z, rig.telemetry, 1 / 60, rig.camera, actions);
                const flexed = rasterIds(entries, rig.camera, W, H, roi);
                const under = rasterIds(entries, rig.camera, W, H, roi, DIGIT_ORDER);
                let bare = 0;
                for (let i = 0; i < w * h; i++) {
                    if (flexed[i] === digit && under[i] === body) bare++;
                    if ((flexed[i] === glove || flexed[i] === digit) !== Boolean(shown[i])) twitch++;
                }
                assert.equal(bare, 0, `${label}: ${bare} flexed digit pixels over the bare wheel body`);
            }
            assert.ok(twitch > 0, `${label}: a full flex changes the outline`);
            actions.digits.fill(0);
            rig.driver.update(rig.cockpit.steeringWheel.rotation.z, rig.telemetry, 1 / 60, rig.camera, actions);
            if (!lowPower && entry.framing === 'full' && entry.fovH === 75 && entry.screen[0] === 16 / 9) {
                livingReport.push(`digits at 1920x1080 'full' 75°: a full flex of all six changes ${twitch} px of the outline`);
            }
            checked++;
        }
        for (const geometry of legacy) geometry.dispose();
        rig.cockpit.dispose();
    }
    assert.equal(checked, VIEW_MATRIX.length * 2, 'every framing projected the digits');
    livingReport.push(`digits vs the authored glove at rest: ${worstRest} px off by more than 1 px over ${checked} views`);
}

// ── The gauntlet: a closed ring at every lock, the heel of the hand inside it ─
// Until W7 the strap was an open tube on the hand. At rest the heel of the
// glove stuck out of it as a tongue, and where the wrist bends (90° and more at
// full lock) the eye looked into it: its far half is culled, so it stood across
// the sleeve as two sharp horns. Now it is the forearm's end, painted over the
// hand.
{
    const RIM = ARM_RIG.gauntlet[ARM_RIG.gauntlet.length - 1][0];
    const [strapFrom] = ARM_RIG.gauntlet[1];
    const wristOf = side => new THREE.Vector3(side * GLOVE_POSE.wrist[0], GLOVE_POSE.wrist[1], GLOVE_POSE.wrist[2]);
    const v = new THREE.Vector3();
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    /** Convex outline of 2D points (monotone chain), anticlockwise in x right, y down turned upright. */
    const outline = points => {
        const sorted = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
        const half = list => {
            const chain = [];
            for (const point of list) {
                while (chain.length > 1 && cross(chain[chain.length - 2], chain[chain.length - 1], point) <= 0) chain.pop();
                chain.push(point);
            }
            return chain.slice(0, -1);
        };
        return [...half(sorted), ...half(sorted.toReversed())];
    };
    /** Depth (m) of the nearest front face of `meshes` per pixel of a W x H screen; Infinity where there is none. */
    const nearestDepth = (meshes, camera, W, H) => {
        const nearest = new Float32Array(W * H).fill(Infinity);
        const modelView = new THREE.Matrix4();
        for (const mesh of meshes) {
            const { position } = mesh.geometry.attributes;
            const { index } = mesh.geometry;
            modelView.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
            const screen = Array.from({ length: position.count }, (_, i) => {
                v.fromBufferAttribute(position, i).applyMatrix4(modelView);
                const depth = -v.z;
                v.applyMatrix4(camera.projectionMatrix);
                return [(v.x + 1) * 0.5 * W, (1 - v.y) * 0.5 * H, depth];
            });
            for (let t = 0; t < (index ? index.count : position.count); t += 3) {
                const [a, b, c] = [0, 1, 2].map(k => screen[index ? index.getX(t + k) : t + k]);
                const area = cross(a, b, c);
                if (area >= 0 || Math.min(a[2], b[2], c[2]) < camera.near) continue;
                for (let y = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))); y <= Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1]))); y++) {
                    for (let x = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))); x <= Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0]))); x++) {
                        const p = [x + 0.5, y + 0.5];
                        const [wa, wb, wc] = [cross(p, b, c) / area, cross(p, c, a) / area, cross(p, a, b) / area];
                        if (wa < 0 || wb < 0 || wc < 0) continue;
                        nearest[y * W + x] = Math.min(nearest[y * W + x], 1 / (wa / a[2] + wb / b[2] + wc / c[2]));
                    }
                }
            }
        }
        return nearest;
    };
    /** From the sleeve to the hand: the suit's cuff, the strap, the knit, the binding. */
    const BANDS = ['trim', 'palm', 'cuff', 'palm'];
    const report = { pictures: 0, pixels: 0, bend: 0, heel: [], crossed: 0, margin: Infinity };
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const rig = mountCockpit(lowPower);
        const { driver, camera } = rig;
        const arms = [-1, 1].map(side => driver.forearms.getObjectByName(`driver-${side < 0 ? 'left' : 'right'}-forearm`));
        const armPose = { shoulder: new THREE.Vector3(), elbow: new THREE.Vector3(), wrist: new THREE.Vector3() };
        const step = steer => {
            rig.cockpit.steeringWheel.rotation.z = steer;
            rig.step();
        };
        rig.view({ screen: SCREENS[0], framing: 'full', fovH: CHASE_TUNING.onboardFovH });
        step(0);

        // The skin: each arm is closed but for the gauntlet's rim round the
        // hand and the upper arm's end at the elbow, which lies on the
        // forearm's round end, so that fills it from every side. No eye finds
        // another opening, whatever the wrist does.
        const scale = rig.cockpit.steeringWheel.scale.x / driver.forearms.scale.x;
        driver.getArmPose('left', armPose);
        const rimY = armPose.foreLength + RIM * scale;
        const ball = ARM_RIG.foreRadius[0][1] * scale;
        const material = overlay();
        const sets = Object.keys(GLOVE_COLOURWAYS).map(colourway => [colourway, createCockpitHands({ lowPower, material, colourway })]);
        for (const arm of arms) {
            const { position } = arm.geometry.attributes;
            const { index } = arm.geometry;
            const key = i => [position.getX(i), position.getY(i), position.getZ(i)].map(value => Math.round(value * 2e4)).join();
            const edges = new Map();
            for (let t = 0; t < index.count; t += 3) {
                const ids = [0, 1, 2].map(k => index.getX(t + k));
                const keys = ids.map(key);
                if (new Set(keys).size < 3) continue;
                for (let k = 0; k < 3; k++) {
                    const pair = [keys[k], keys[(k + 1) % 3]].sort().join('|');
                    edges.set(pair, [(edges.get(pair)?.[0] ?? 0) + 1, ids[k], ids[(k + 1) % 3]]);
                }
            }
            const onRim = i => Math.abs(position.getY(i) - rimY) < 1e-4;
            const onBall = i => Math.abs(v.fromBufferAttribute(position, i).length() - ball) < 1e-4;
            const open = [...edges.values()].filter(([uses]) => uses !== 2);
            const rim = open.filter(([, a, b]) => onRim(a) && onRim(b));
            assert.ok(rim.length >= 8 && open.every(([uses, a, b]) => uses === 1 && (onRim(a) && onRim(b) || onBall(a) && onBall(b))),
                `${tier} ${arm.name}: open edges only round the hand and on the elbow's ball (${rim.length} of ${open.length} round the hand)`);

            // The bands in their order, on every set: graphite's cuff and knit
            // are one grey, but ivory's cuff is the red that must stay away
            // from the hand. The strap's pull tab is a darker tone of the strap.
            for (const [colourway, dressed] of sets) {
                const { color } = dressed.forearms.getObjectByName(arm.name).geometry.attributes;
                assert.equal(color.count, position.count, `${tier} ${arm.name} ${colourway}: the same vertices`);
                /** The share of `albedo` a vertex wears; NaN for another hue. */
                const shareOf = (i, albedo) => {
                    const share = color.getY(i) / albedo.g;
                    return Math.max(Math.abs(color.getX(i) - share * albedo.r), Math.abs(color.getZ(i) - share * albedo.b)) < 0.003 ? share : NaN;
                };
                BANDS.forEach((key, k) => {
                    const [from, to] = [k, k + 1].map(ring => armPose.foreLength + ARM_RIG.gauntlet[ring][0] * scale);
                    const albedo = new THREE.Color(GLOVE_COLOURWAYS[colourway][key]);
                    let worn = 0;
                    let tab = 0;
                    for (let t = 0; t < index.count; t += 3) {
                        const ids = [0, 1, 2].map(i => index.getX(t + i));
                        if (!ids.every(i => position.getY(i) > from - 1e-5 && position.getY(i) < to + 1e-5)) continue;
                        worn++;
                        const shares = ids.map(i => shareOf(i, albedo));
                        if (k === 1 && shares.every(share => Math.abs(share - ARM_RIG.strapTab.tone) < 0.01)) tab++;
                        else assert.ok(shares.every(share => Math.abs(share - 1) < 1e-3), `${tier} ${arm.name} ${colourway}: gauntlet band ${k} from the sleeve wears ${key}`);
                    }
                    assert.equal(worn, 2 * rim.length, `${tier} ${arm.name}: band ${k} goes all the way round`);
                    assert.ok(k === 1 ? tab >= 2 && tab < worn / 4 : tab === 0, `${tier} ${arm.name}: the pull tab is a patch of the strap (${tab} of ${worn} faces)`);
                });
                // Nothing on the sleeve but the suit's cloth: on ivory the trim
                // is red, and red on the arm would cross the view at lock.
                const suit = new THREE.Color(PALETTE.sleeve.suit);
                for (let i = 0; i < color.count; i++) {
                    if (position.getY(i) > armPose.foreLength + ARM_RIG.gauntlet[0][0] * scale - 1e-5) continue;
                    const share = shareOf(i, suit);
                    assert.ok(share > 0.2 && share < 1 + 1e-6, `${tier} ${arm.name} ${colourway}: the sleeve is the suit's cloth (${share.toFixed(2)} of it at vertex ${i})`);
                }
            }
        }
        for (const [, dressed] of sets) dressed.dispose();
        material.dispose();

        // The heel: every vertex of the glove, the digits and the free fist
        // that lies past the wrist at rest is nearer to it than the gauntlet
        // reaches, so the gauntlet holds it at every bend, on the wheel and in
        // the tear-off. Which vertices those are depends on where the framing
        // puts the elbow, so every framing is measured. Its contact shade
        // (cuffRim) is baked where the resting gauntlet ends.
        let heel = 0;
        for (const { screen, framing, fovH } of VIEW_MATRIX) {
            rig.view({ screen, framing, fovH });
            step(0);
            const handsFromFrame = driver.getAttachedMatrix('left', new THREE.Matrix4()).invert();
            for (const side of [-1, 1]) {
                const label = `${tier} '${framing}' ${screen[1]}x${screen[2]} ${fovH}°`;
                const wrist = wristOf(side);
                driver.getArmPose(side < 0 ? 'left' : 'right', armPose);
                const towardsElbow = armPose.elbow.clone().applyMatrix4(handsFromFrame).sub(wrist).normalize();
                const { centre, radius } = GLOVE_POSE.cuffRim;
                const shadeOff = wrist.clone().addScaledVector(towardsElbow, -RIM).distanceTo(v.set(side * centre[0], centre[1], centre[2]));
                assert.ok(shadeOff < 0.006 && radius === ARM_RIG.gauntlet[ARM_RIG.gauntlet.length - 1][1],
                    `${label}: the heel's contact shade is ${(shadeOff * 1000).toFixed(1)} mm off the gauntlet's rim`);
                for (const mesh of [driver.hands.getObjectByName('driver-racing-gloves'), driver.hands.getObjectByName('driver-digits'), driver.freeFist]) {
                    const { position } = mesh.geometry.attributes;
                    for (let i = 0; i < position.count; i++) {
                        if (Math.sign(position.getX(i)) !== side) continue;
                        v.fromBufferAttribute(position, i).sub(wrist);
                        if (v.dot(towardsElbow) <= 0) continue;
                        heel = Math.max(heel, v.length());
                        assert.ok(v.length() < RIM, `${label} ${mesh.name}: ${(v.length() * 1000).toFixed(1)} mm from the wrist, past the gauntlet's ${RIM * 1000} mm`);
                    }
                }
            }
        }
        report.heel.push((heel * 1000).toFixed(1));

        // The picture: inside the gauntlet's own outline (convex, so without
        // tips) nothing shows but the arm: no hand, no wheel, no road.
        const views = lowPower
            ? [[SCREENS[3], 'close', 90], [SCREENS[3], 'close', 75], [SCREENS[3], 'full', 90]]
            : [[SCREENS[0], 'full', 75], [SCREENS[0], 'full', 90], [SCREENS[1], 'full', 105], [SCREENS[0], 'close', 75], [SCREENS[2], 'close', 90]];
        for (const [screen, framing, fovH] of views) {
            const [, W, H] = screen;
            rig.view({ screen, framing, fovH });
            for (let k = -19; k <= 19; k++) {
                const steer = Math.max(-LOCK, Math.min(LOCK, k / 10));
                step(steer);
                for (const side of [-1, 1]) {
                    const label = `${tier} '${framing}' ${W}x${H} ${fovH}° ${side < 0 ? 'left' : 'right'} at ${steer.toFixed(1)}`;
                    const arm = arms[side < 0 ? 0 : 1];
                    if (!arm.visible) continue;
                    driver.getArmPose(side < 0 ? 'left' : 'right', armPose);
                    // What the wrist bends by: the resting forearm, fixed to the hand, against the forearm.
                    const resting = wristOf(side).sub(new THREE.Vector3(side * GLOVE_POSE.cuffRim.centre[0], ...GLOVE_POSE.cuffRim.centre.slice(1)))
                        .transformDirection(driver.getAttachedMatrix('left', new THREE.Matrix4()));
                    report.bend = Math.max(report.bend, resting.angleTo(armPose.elbow.clone().sub(armPose.wrist)));
                    const { position } = arm.geometry.attributes;
                    const from = armPose.foreLength + strapFrom * (rig.cockpit.steeringWheel.scale.x / driver.forearms.scale.x) - 1e-5;
                    const points = [];
                    for (let i = 0; i < position.count; i++) {
                        if (position.getY(i) < from) continue;
                        v.fromBufferAttribute(position, i).applyMatrix4(arm.matrixWorld).project(camera);
                        points.push([(v.x + 1) * 0.5 * W, (1 - v.y) * 0.5 * H]);
                    }
                    const hull = outline(points);
                    const roi = [Math.max(0, Math.floor(Math.min(...hull.map(p => p[0])))), Math.max(0, Math.floor(Math.min(...hull.map(p => p[1])))),
                        Math.min(W, Math.ceil(Math.max(...hull.map(p => p[0])))), Math.min(H, Math.ceil(Math.max(...hull.map(p => p[1]))))];
                    if (roi[2] <= roi[0] || roi[3] <= roi[1]) continue;
                    const drawn = [];
                    rig.cockpit.group.traverseVisible(object => {
                        if (object.isMesh && object.material.colorWrite !== false) drawn.push(object);
                    });
                    drawn.sort((a, b) => a.renderOrder - b.renderOrder);
                    const ids = rasterIds(drawn.map(object => ({
                        order: object.renderOrder, geometry: object.geometry, matrix: object.matrixWorld, doubleSided: object.material.side === THREE.DoubleSide,
                    })), camera, W, H, roi);
                    let gaps = 0;
                    let inside = 0;
                    for (let y = roi[1]; y < roi[3]; y++) {
                        for (let x = roi[0]; x < roi[2]; x++) {
                            const pixel = [x + 0.5, y + 0.5];
                            // A pixel in from the outline: its edge pixels are half covered.
                            if (!hull.every((a, i) => cross(a, hull[(i + 1) % hull.length], pixel) >= Math.hypot(hull[(i + 1) % hull.length][0] - a[0], hull[(i + 1) % hull.length][1] - a[1]))) continue;
                            inside++;
                            const id = ids[(y - roi[1]) * (roi[2] - roi[0]) + x - roi[0]];
                            if (id < 0 || !arms.includes(drawn[id])) gaps++;
                        }
                    }
                    if (inside === 0) continue;
                    report.pictures++;
                    report.pixels += inside;
                    assert.equal(gaps, 0, `${label}: ${gaps} of ${inside} px inside the gauntlet's outline show something else`);
                }
                // The arms paint after the wheel, the screen and the caps: right, as none of them is nearer.
                if (k % 3 === 0) {
                    const [w, h] = [240, Math.round(240 * H / W)];
                    const armDepth = nearestDepth(arms.filter(arm => arm.visible), camera, w, h);
                    const wheel = [];
                    rig.cockpit.steeringWheel.traverseVisible(object => { if (object.isMesh && !object.name.startsWith('driver-')) wheel.push(object); });
                    const wheelDepth = nearestDepth(wheel, camera, w, h);
                    armDepth.forEach((depth, i) => {
                        if (depth === Infinity || wheelDepth[i] === Infinity) return;
                        report.crossed++;
                        report.margin = Math.min(report.margin, wheelDepth[i] - depth);
                        assert.ok(depth < wheelDepth[i], `${tier} '${framing}' ${W}x${H} ${fovH}° at ${steer.toFixed(1)}: an arm ${((depth - wheelDepth[i]) * 1000).toFixed(1)} mm behind the wheel paints over it`);
                    });
                }
            }
        }
        rig.cockpit.dispose();
    }
    assert.ok(report.pictures > 300 && report.bend > THREE.MathUtils.degToRad(85) && report.crossed > 1000,
        `the gauntlets were seen (${report.pictures} pictures), bent (${THREE.MathUtils.radToDeg(report.bend).toFixed(0)}°) and over the wheel (${report.crossed} px)`);
    livingReport.push(`gauntlet: ${report.pictures} pictures over -${LOCK}..${LOCK} rad (the wrist bends up to ${THREE.MathUtils.radToDeg(report.bend).toFixed(0)}°), 0 of ${report.pixels} px inside its outline show the hand, the wheel or the road; over ${VIEW_MATRIX.length} framings the heel ends ${report.heel.join(' / ')} mm from the wrist at most (desktop / low power), the gauntlet ${(RIM * 1000).toFixed(0)}; the arms are ${(report.margin * 1000).toFixed(0)} mm or more in front of the wheel they cross`);
}

// ── The sleeve: cloth in folds, turned with the wrist ───────────────────────
{
    const turnOf = steer => -steer * (ARM_RIG.wristTurn[0] + ARM_RIG.wristTurn[1] * steer * steer);
    const report = { swell: [Infinity, 0], misfit: 0 };
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const rig = mountCockpit(lowPower);
        const { driver } = rig;
        const armPose = { shoulder: new THREE.Vector3(), elbow: new THREE.Vector3(), wrist: new THREE.Vector3() };
        for (const [name, screen, framing] of [['left', SCREENS[0], 'full'], ['right', SCREENS[0], 'full'], ['left', SCREENS[3], 'close'], ['right', SCREENS[3], 'close']]) {
            const label = `${tier} '${framing}' ${name}`;
            const arm = driver.forearms.getObjectByName(`driver-${name}-forearm`);
            const { position, normal } = arm.geometry.attributes;
            rig.view({ screen, framing, fovH: CHASE_TUNING.onboardFovH });
            // Without the camera every arm draws, so its vertices are always the pose's.
            const step = steer => {
                rig.cockpit.steeringWheel.rotation.z = steer;
                driver.update(steer, {}, 1 / 60);
                rig.cockpit.group.updateMatrixWorld(true);
            };
            rig.step();
            step(0);
            driver.getArmPose(name, armPose);
            const scale = rig.cockpit.steeringWheel.scale.x / driver.forearms.scale.x;
            const rest = Float32Array.from(position.array);
            const smooth = t => {
                const stations = ARM_RIG.foreRadius;
                const k = Math.max(1, stations.findIndex(([at]) => t <= at));
                const [[t0, r0], [t1, r1]] = [stations[k - 1], stations[k]];
                return r0 + (r1 - r0) * THREE.MathUtils.smoothstep(t, t0, t1);
            };
            const cuffAt = armPose.foreLength + ARM_RIG.gauntlet[0][0] * scale;
            // The forearm's vertices come first and end with the gauntlet's rim.
            const all = Array.from({ length: position.count }, (_, i) => i);
            const rim = all.filter(i => Math.abs(rest[i * 3 + 1] - armPose.foreLength - ARM_RIG.gauntlet.at(-1)[0] * scale) < 1e-5);
            const upperStart = rim.at(-1) + 1;
            const cloth = [];
            for (let i = 0; i < upperStart; i++) {
                const t = rest[i * 3 + 1] / armPose.foreLength;
                if (t > 0.03 && rest[i * 3 + 1] < cuffAt - 1e-6) cloth.push([i, t]);
            }
            // At full lock the upper arm is turned up to the light, in the
            // corner of the picture: baked darker than the elbow it runs
            // into, it does not stand there as a pale patch.
            const { color } = arm.geometry.attributes;
            const suit = new THREE.Color(PALETTE.sleeve.suit);
            const share = i => color.getY(i) / suit.g;
            const elbow = all.slice(0, upperStart).filter(i => rest[i * 3 + 1] < 0.02 * armPose.foreLength);
            const [paleUpper, paleElbow] = [all.slice(upperStart), elbow].map(list => Math.max(...list.map(share)));
            assert.ok(elbow.length > 8 && paleUpper < 0.85 * paleElbow, `${label}: no pale elbow (the upper arm ${paleUpper.toFixed(2)} of the suit, the elbow ${paleElbow.toFixed(2)})`);
            // The folds: the cloth swells and sinks round the bone's own
            // taper, and at the creases its sides lean both ways.
            const swell = cloth.map(([i, t]) => Math.hypot(rest[i * 3], rest[i * 3 + 2]) / scale / smooth(t));
            report.swell = [Math.min(report.swell[0], ...swell), Math.max(report.swell[1], ...swell)];
            assert.ok(Math.min(...swell) < 0.975 && Math.max(...swell) > 1.02, `${label}: the sleeve is not a plain cone (${Math.min(...swell).toFixed(3)}..${Math.max(...swell).toFixed(3)} of its taper)`);
            const lean = cloth.map(([i]) => normal.getY(i));
            assert.ok(Math.min(...lean) < -0.35 && Math.max(...lean) > 0.35, `${label}: the creases catch the light on both sides (${Math.min(...lean).toFixed(2)}, ${Math.max(...lean).toFixed(2)})`);

            // The turn: nothing at the elbow, all of it at the wrist, between
            // them in proportion; nothing at rest; no jump anywhere.
            const roundOf = (array, i) => Math.atan2(array[i * 3 + 2], array[i * 3]);
            const wrapped = angle => angle - Math.PI * 2 * Math.round(angle / (Math.PI * 2));
            const turned = i => wrapped(roundOf(rest, i) - roundOf(position.array, i));
            assert.ok(rim.length >= 8 && cloth.length > 40 && upperStart < position.count, `${label}: the rim, the cloth and the upper arm were found`);
            // What the hand does against the forearm: its rotation since rest,
            // seen from the forearm, with the bend (swing) taken out.
            const hand = driver.hands;
            const relative = () => arm.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(hand.getWorldQuaternion(new THREE.Quaternion()));
            const atRest = relative();
            let last = 0;
            for (let k = 1; k <= 38; k++) {
                for (const steer of [k * 0.05, -k * 0.05]) {
                    step(steer);
                    const q = relative().multiply(atRest.clone().invert());
                    const twist = wrapped(2 * Math.atan2(q.y, q.w));
                    const drawn = turned(rim[0]);
                    assert.ok(rim.every(i => Math.abs(wrapped(turned(i) - drawn)) < 1e-4), `${label} at ${steer.toFixed(2)}: the gauntlet turns as one`);
                    assert.ok(Math.abs(wrapped(drawn - turnOf(steer))) < 1e-4, `${label} at ${steer.toFixed(2)}: the gauntlet turns ${drawn.toFixed(3)} rad (ARM_RIG.wristTurn ${turnOf(steer).toFixed(3)})`);
                    report.misfit = Math.max(report.misfit, Math.abs(wrapped(drawn - twist)));
                    for (const [i, t] of cloth) {
                        assert.ok(Math.abs(wrapped(turned(i) - t * drawn)) < 2e-3, `${label} at ${steer.toFixed(2)}: the sleeve turns with the wrist, less towards the elbow (${turned(i).toFixed(3)} at ${t.toFixed(2)})`);
                    }
                    if (steer > 0) {
                        assert.ok(drawn < last && last - drawn < 0.07, `${label} at ${steer.toFixed(2)}: the turn only grows, without a jump`);
                        last = drawn;
                    }
                }
            }
            step(0);
            assert.deepEqual(position.array, rest, `${label}: back at rest the sleeve is untwisted, bit for bit`);
        }
        rig.cockpit.dispose();
    }
    assert.ok(report.misfit < THREE.MathUtils.degToRad(9), `the drawn turn follows the hand's own within 9° (${THREE.MathUtils.radToDeg(report.misfit).toFixed(1)}°)`);
    livingReport.push(`sleeve: folds from ${(100 * (report.swell[0] - 1)).toFixed(1)}% to +${(100 * (report.swell[1] - 1)).toFixed(1)}% of the arm's taper; at full lock the wrist turns it ${THREE.MathUtils.radToDeg(-turnOf(LOCK)).toFixed(0)}°, within ${THREE.MathUtils.radToDeg(report.misfit).toFixed(1)}° of what the hand does over the whole lock`);
}

// ── A glove, not a mitten: what the driver's eye sees of the hand ───────────
// Painter's pictures of the baked colours alone, no light: dark gaps between
// the fingers, folds across them, a suede guard over the knuckles and sewn
// lines on the back, at rest and at full lock, on every colourway.
{
    const luma = hex => {
        const { r, g, b } = new THREE.Color(hex);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const report = { gap: 0, guard: 1 };
    /** Baked luminance over the knit's at every pixel centre of `roi` where the hand is painted last, else NaN. */
    const tonesOf = (rig, W, H, roi, knit) => {
        const drawn = [];
        rig.cockpit.group.traverseVisible(object => {
            if (object.isMesh && object.material.colorWrite !== false) drawn.push(object);
        });
        drawn.sort((a, b) => a.renderOrder - b.renderOrder);
        const tones = new Float32Array((roi[2] - roi[0]) * (roi[3] - roi[1])).fill(NaN);
        const ids = rasterIds(drawn.map(object => ({
            order: object.renderOrder, geometry: object.geometry, matrix: object.matrixWorld, doubleSided: object.material.side === THREE.DoubleSide,
        })), rig.camera, W, H, roi, Infinity, tones);
        const hand = new Set(['driver-racing-gloves', 'driver-digits'].map(name => drawn.findIndex(object => object.name === name)));
        return tones.map((tone, i) => (hand.has(ids[i]) ? tone / knit : NaN));
    };
    const point = new THREE.Vector3();
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const rig = mountCockpit(lowPower);
        const [screen, framing] = lowPower ? [SCREENS[3], 'close'] : [SCREENS[0], 'full'];
        const [, W, H] = screen;
        rig.view({ screen, framing, fovH: lowPower ? CHASE_TUNING.onboardFovPilot : CHASE_TUNING.onboardFovH });
        const gloves = rig.driver.hands.getObjectByName('driver-racing-gloves');
        const digits = rig.driver.hands.getObjectByName('driver-digits');
        for (const colourway of Object.keys(GLOVE_COLOURWAYS)) {
            const material = overlay();
            const dressed = createCockpitHands({ lowPower, material, colourway });
            for (const mesh of [gloves, digits]) {
                mesh.geometry.setAttribute('color', dressed.hands.getObjectByName(mesh.name).geometry.attributes.color.clone());
            }
            dressed.dispose();
            material.dispose();
            const knit = luma(GLOVE_COLOURWAYS[colourway].fabric);
            const suede = luma(GLOVE_COLOURWAYS[colourway].palm) / knit;
            // Each hand at rest, and over the rim at the lock that takes it there.
            for (const [side, steer] of [[-1, 0], [1, 0], [1, LOCK], [-1, -LOCK]]) {
                const label = `${colourway} ${tier} ${side < 0 ? 'left' : 'right'} hand at ${steer.toFixed(1)}`;
                rig.cockpit.steeringWheel.rotation.z = steer;
                rig.step();
                /** Pixel of a wheel-local point of this hand. */
                const pixel = ([x, y, z]) => {
                    point.set(side * x, y, z).applyMatrix4(gloves.matrixWorld).project(rig.camera);
                    return [(point.x + 1) * 0.5 * W, (1 - point.y) * 0.5 * H];
                };
                const corners = [...GLOVE_POSE.body.flatMap(([y, ex, ez, kx, kz]) => [[ex, y, ez], [kx, y, kz]]), ...GLOVE_POSE.fingers.flatMap(finger => finger.points),
                    ...GLOVE_POSE.thumb.points].map(pixel);
                const pad = lowPower ? 14 : 40;
                const roi = [0, 1].map(k => Math.floor(Math.min(...corners.map(p => p[k])) - pad))
                    .concat([0, 1].map(k => Math.ceil(Math.max(...corners.map(p => p[k])) + pad)));
                [roi[0], roi[1], roi[2], roi[3]] = [Math.max(0, roi[0]), Math.max(0, roi[1]), Math.min(W, roi[2]), Math.min(H, roi[3])];
                const tones = tonesOf(rig, W, H, roi, knit);
                const at = ([x, y]) => {
                    const [X, Y] = [Math.floor(x), Math.floor(y)];
                    return X >= roi[0] && Y >= roi[1] && X < roi[2] && Y < roi[3] ? tones[(Y - roi[1]) * (roi[2] - roi[0]) + X - roi[0]] : NaN;
                };
                /** Tones along a run of pixels, without those the hand does not own. */
                const along = (from, to) => {
                    const steps = Math.ceil(2 * Math.hypot(to[0] - from[0], to[1] - from[1]));
                    return Array.from({ length: steps + 1 }, (_, i) => at([0, 1].map(k => from[k] + (to[k] - from[k]) * i / steps))).filter(Number.isFinite);
                };
                /** Dark lines a run crosses: stretches under `limit` with lighter cloth on both sides. */
                const lines = (run, limit) => {
                    let count = 0;
                    for (let i = 1; i < run.length; i++) {
                        if (run[i] < limit && run[i - 1] >= limit && run.slice(i).some(tone => tone >= limit)) count++;
                    }
                    return count;
                };
                // Outer surface of a finger at a share of its length.
                const back = (finger, u) => {
                    const curve = curveOf(finger.points);
                    const centre = curve.getPointAt(u);
                    const tangent = curve.getTangentAt(u);
                    const outward = new THREE.Vector3(finger.points[0][0] - 0.214, 0, finger.points[0][2] - 0.016);
                    outward.addScaledVector(tangent, -outward.dot(tangent)).normalize();
                    return centre.addScaledVector(outward, radiusAt(finger.radius, u)).toArray();
                };
                const fingers = GLOVE_POSE.fingers;
                // Between two fingers the picture goes dark: a line, not a soft
                // shade (0.65x the knit until W7's second step). Read short of
                // the first fold, and not at the little finger, whose root the
                // suede guard covers.
                for (let i = 2; i < fingers.length; i++) {
                    const darkest = Math.min(...[0.15, 0.2].map(u => {
                        const run = along(pixel(back(fingers[i - 1], u)), pixel(back(fingers[i], u)));
                        const deep = run.indexOf(Math.min(...run));
                        return run.length > 4 && Math.max(...run.slice(0, deep)) > 0.6 && Math.max(...run.slice(deep)) > 0.6 ? run[deep] : 1;
                    }));
                    assert.ok(darkest < 0.4, `${label}: a dark gap between fingers ${i - 1} and ${i} (${darkest.toFixed(2)}x the knit)`);
                    report.gap = Math.max(report.gap, darkest);
                }
                // At least one fold across the back of every finger that bends.
                for (const index of GLOVE_POSE.digits) {
                    const path = Array.from({ length: 25 }, (_, k) => pixel(back(fingers[index], 0.12 + k / 24 * 0.7)));
                    const folds = lines(path.slice(1).flatMap((p, k) => along(path[k], p)), 0.5);
                    assert.ok(folds >= 1, `${label}: finger ${index} has a joint`);
                }
                // The back of the hand, over the middle of the palm: suede over
                // the knuckles, then knit with sewn lines. On ivory the piping
                // runs into the suede, which is as dark: one line fewer.
                const slice = GLOVE_POSE.body[3];
                const facing = new THREE.Vector3(slice[2] - slice[4], 0, slice[3] - slice[1]).normalize();
                const over = share => [slice[1] + (slice[3] - slice[1]) * share + facing.x * slice[5], slice[0], slice[2] + (slice[4] - slice[2]) * share + facing.z * slice[5]];
                const across = along(pixel(over(1.25)), pixel(over(-0.1)));
                const guard = across.filter(tone => Math.abs(tone - suede) < 0.08).length / across.length;
                assert.ok(guard > 0.15, `${label}: a suede guard over the knuckles (${(100 * guard).toFixed(0)}% of the way over the back)`);
                assert.ok(lines(across, 0.55) >= (lowPower ? 1 : 2), `${label}: sewn lines on the back (${lines(across, 0.55)})`);
                report.guard = Math.min(report.guard, guard);
            }
        }
        rig.cockpit.dispose();
    }
    livingReport.push(`glove: between two fingers at most ${report.gap.toFixed(2)}x the knit, a fold on every finger that bends, a suede guard over at least ${(100 * report.guard).toFixed(0)}% of the back, sewn lines; three sets, both tiers, at rest and at full lock`);
}

// ── Tear-off hand-over: the free fist draws the hand the wheel drew ────────
// At t = 0 the free fist (FREE_FIST_ORDER, over everything) stands in for
// the wheel's left glove and digits (under the grips). It is built at its
// own detail ('fist' on desktop, 'high' over a 'low' glove on low power) and
// its digits keep their run-ons, so its picture is not the wheel's bit for
// bit: beyond 1 px, at most HANDOVER_SHARE ([desktop, low power]) of the
// hand's pixels may appear or vanish at the swap. Low power has more room:
// its fingers go from 8 sides to 12 and its knuckles get their full number of
// rows, so on a screen 1920 px wide the outline grows by up to 80 of 24,889.
{
    const HANDOVER_SHARE = [0.0025, 0.004];
    const views = [
        { screen: [16 / 9, 1920, 1080], framing: 'full', fovH: 75 },
        { screen: [16 / 9, 1920, 1080], framing: 'full', fovH: 90 },
        { screen: [21 / 9, 2520, 1080], framing: 'close', fovH: 105 },
        { screen: [812 / 375, 812, 375], framing: 'close', fovH: 90 },
    ];
    const near = (mask, w, h, x, y) => {
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                const X = x + dx;
                const Y = y + dy;
                if (X >= 0 && Y >= 0 && X < w && Y < h && mask[Y * w + X]) return true;
            }
        }
        return false;
    };
    const HAND = new Set(['driver-racing-gloves', 'driver-digits', 'driver-free-fist']);
    /** The hand's pixels in `roi`: the last painted entry is a glove, a digit or the free fist. */
    const handPixels = (rig, W, H, roi) => {
        const drawn = [];
        rig.cockpit.group.traverseVisible(object => {
            if (object.isMesh && object.material.colorWrite !== false) drawn.push(object);
        });
        drawn.sort((a, b) => a.renderOrder - b.renderOrder);
        const entries = drawn.map(object => ({
            name: object.name, order: object.renderOrder, geometry: object.geometry, matrix: object.matrixWorld,
            doubleSided: object.material.side === THREE.DoubleSide,
        }));
        const ids = rasterIds(entries, rig.camera, W, H, roi);
        return Uint8Array.from(ids, id => (id >= 0 && HAND.has(entries[id].name) ? 1 : 0));
    };
    let worst = 0;
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const rig = mountCockpit(lowPower);
        const fist = rig.driver.freeFist;
        const v = new THREE.Vector3();
        for (const entry of views) {
            const [, W, H] = entry.screen;
            const label = `${tier} '${entry.framing}' ${W}x${H} ${entry.fovH}°`;
            rig.view(entry);
            rig.gesture.active = false;
            rig.step();
            const rest = () => handPixels(rig, W, H, roi);
            // The region: the free fist's box at t = 0, 4 px round it.
            rig.gesture.active = true;
            rig.gesture.aborting = false;
            rig.gesture.t = 0;
            rig.step();
            assert.ok(fist.visible, `${label}: the free fist stands in at t = 0`);
            let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
            const position = fist.geometry.attributes.position;
            for (let i = 0; i < position.count; i++) {
                v.fromBufferAttribute(position, i).applyMatrix4(fist.matrixWorld).project(rig.camera);
                x0 = Math.min(x0, (v.x + 1) * 0.5 * W);
                x1 = Math.max(x1, (v.x + 1) * 0.5 * W);
                y0 = Math.min(y0, (1 - v.y) * 0.5 * H);
                y1 = Math.max(y1, (1 - v.y) * 0.5 * H);
            }
            const roi = [Math.max(0, Math.floor(x0) - 4), Math.max(0, Math.floor(y0) - 4), Math.min(W, Math.ceil(x1) + 4), Math.min(H, Math.ceil(y1) + 4)];
            const w = roi[2] - roi[0];
            const h = roi[3] - roi[1];
            assert.ok(w > 0 && h > 0, `${label}: the fist is in view at t = 0`);
            const swapped = handPixels(rig, W, H, roi);
            rig.gesture.active = false;
            rig.step();
            const before = rest();
            let pixels = 0;
            let appear = 0;
            let vanish = 0;
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    pixels += before[y * w + x];
                    if (swapped[y * w + x] && !near(before, w, h, x, y)) appear++;
                    if (before[y * w + x] && !near(swapped, w, h, x, y)) vanish++;
                }
            }
            assert.ok(pixels > 0, `${label}: the left hand is drawn`);
            worst = Math.max(worst, appear / pixels, vanish / pixels);
            const room = HANDOVER_SHARE[Number(lowPower)] * pixels;
            assert.ok(appear <= room && vanish <= room,
                `${label}: the tear-off's hand-over adds ${appear} and drops ${vanish} of ${pixels} hand pixels beyond 1 px`);
        }
        rig.cockpit.dispose();
    }
    livingReport.push(`tear-off hand-over at t = 0: at most ${(worst * 100).toFixed(2)}% of the hand's pixels appear or vanish beyond 1 px (limit ${HANDOVER_SHARE.map(share => share * 100).join(' and ')}%)`);
}

// ── Thumb lean (plan X23): towards OT/BOOST, off the rest, never touching ───
{
    const reach = THUMB_REACH.right;
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const material = overlay();
        const driver = createCockpitHands({ lowPower, material });
        const gloves = driver.hands.getObjectByName('driver-racing-gloves');
        const { position, normal } = gloves.geometry.attributes;
        const rest = Float32Array.from(position.array);
        const actions = createActionOutputs(COCKPIT_LAYOUT.buttons.length);
        // Distance from a point to a button's cap (a cylinder from the face to its top).
        const capDistance = (x, y, z, button) => {
            const radial = Math.hypot(x - button.x, y - button.y) - button.capRadius;
            const above = z - button.capTopZ;
            if (radial <= 0) return above;
            return above <= 0 ? radial : Math.hypot(radial, above);
        };
        // The thumb and thenar: every vertex a full lean and lift moves.
        const thumb = new Uint8Array(position.count);
        actions.thumb.fill(1);
        actions.thumbTarget[0] = COCKPIT_LAYOUT.buttons.findIndex(button => button.lean === 'right');
        actions.thumbTarget[1] = COCKPIT_LAYOUT.buttons.findIndex(button => button.lean === 'left');
        driver.update(0, {}, 1 / 60, null, actions);
        for (let i = 0; i < position.count; i++) {
            thumb[i] = position.array[i * 3 + 2] !== rest[i * 3 + 2] ? 1 : 0;
        }
        actions.thumb.fill(0);
        actions.thumbTarget.fill(-1);
        driver.update(0, {}, 1 / 60, null, actions);
        assert.deepEqual(position.array, rest);
        const clearance = () => {
            let face = Infinity;
            let caps = Infinity;
            for (let i = 0; i < position.count; i++) {
                if (!thumb[i]) continue;
                const k = i * 3;
                face = Math.min(face, position.array[k + 2] - COCKPIT_LAYOUT.faceZ);
                for (const button of COCKPIT_LAYOUT.buttons) {
                    const side = Math.sign(position.array[k]);
                    if (Math.sign(button.x) !== side) continue;
                    caps = Math.min(caps, capDistance(position.array[k], position.array[k + 1], position.array[k + 2], button));
                }
            }
            return { face, caps };
        };
        const atRest = clearance();
        for (const [hand, name] of [[0, 'right'], [1, 'left']]) {
            const side = hand === 0 ? 1 : -1;
            const target = COCKPIT_LAYOUT.buttons.findIndex(button => button.lean === name);
            assert.ok(target >= 0, `${name}: the layout names a cap to lean to`);
            const button = COCKPIT_LAYOUT.buttons[target];
            const pivot = [side * reach.pivot[0], reach.pivot[1]];
            // The thumb's tip: the vertex a full lean moves furthest.
            let tip = -1;
            {
                actions.thumb[hand * 2] = 1;
                actions.thumbTarget[hand] = target;
                driver.update(0, {}, 1 / 60, null, actions);
                let furthest = 0;
                for (let i = 0; i < position.count; i++) {
                    const d = Math.hypot(position.array[i * 3] - rest[i * 3], position.array[i * 3 + 1] - rest[i * 3 + 1]);
                    if (d > furthest) {
                        furthest = d;
                        tip = i;
                    }
                }
                actions.thumb.fill(0);
                actions.thumbTarget.fill(-1);
                driver.update(0, {}, 1 / 60, null, actions);
            }
            const heading = (x, y) => Math.atan2(y - pivot[1], x - pivot[0]);
            const towards = heading(button.x, button.y);
            for (const lift of [0, 1]) {
                actions.thumb.fill(0);
                actions.thumbTarget.fill(-1);
                actions.thumb[hand * 2] = 1;
                actions.thumb[hand * 2 + 1] = lift;
                actions.thumbTarget[hand] = target;
                const version = position.version;
                const leanBytes = sentBytes([driver.hands, driver.forearms], () => driver.update(0, {}, 1 / 60, null, actions));
                assert.ok(position.version > version, `${tier} ${name}: a lean re-sends the glove`);
                // The glove whole: plan v2 §7's accepted worst case, not the 25 / 10 KB of other animation.
                assert.ok(leanBytes <= THUMB_LEAN_UPLOAD[Number(lowPower)],
                    `${tier} ${name}: ${leanBytes} B per lean frame (≤ ${THUMB_LEAN_UPLOAD[Number(lowPower)]})`);
                if (lift === 1 && hand === 0) livingReport.push(`thumb lean (${tier}): ${(leanBytes / 1024).toFixed(1)} KB per lean frame (THUMB_LEAN_UPLOAD ${THUMB_LEAN_UPLOAD[Number(lowPower)] / 1024} KB)`);
                const k = tip * 3;
                let turn = heading(position.array[k], position.array[k + 1]) - heading(rest[k], rest[k + 1]);
                turn -= Math.PI * 2 * Math.round(turn / (Math.PI * 2));
                assert.ok(Math.abs(turn) <= THREE.MathUtils.degToRad(reach.leanMaxDeg) + 1e-6 && Math.abs(turn) > THREE.MathUtils.degToRad(reach.leanMaxDeg) * 0.95,
                    `${tier} ${name}: a full lean turns the thumb ${THREE.MathUtils.radToDeg(turn).toFixed(2)}° (≤ ${reach.leanMaxDeg}°)`);
                const before = Math.abs(heading(rest[k], rest[k + 1]) - towards);
                const after = Math.abs(heading(position.array[k], position.array[k + 1]) - towards);
                assert.ok(after < before, `${tier} ${name}: the lean turns towards ${button.label}`);
                assert.ok(Math.abs(position.array[k + 2] - rest[k + 2] - lift * reach.liftZ) < 1e-6, `${tier} ${name}: lifted ${lift * 4} mm`);
                const { face, caps } = clearance();
                assert.ok(face > 0, `${tier} ${name}: the thumb never crosses the face plane`);
                assert.ok(caps >= 0.002, `${tier} ${name}: the thumb stays ${(caps * 1000).toFixed(1)} mm off every cap (≥ 2 mm)`);
                // The other hand's glove is untouched.
                for (let i = 0; i < position.count; i++) {
                    if (Math.sign(rest[i * 3]) === -side) assert.equal(position.array[i * 3], rest[i * 3]);
                }
                // The thenar follows at THUMB_RIG.thenarWeight: its vertices move less than the thumb.
                if (lift === 1 && !lowPower && hand === 0) {
                    let thenarLift = Infinity;
                    for (let i = 0; i < position.count; i++) {
                        const rise = position.array[i * 3 + 2] - rest[i * 3 + 2];
                        if (rise > 1e-7) thenarLift = Math.min(thenarLift, rise);
                    }
                    assert.ok(Math.abs(thenarLift - THUMB_RIG.thenarWeight * reach.liftZ) < 1e-6, 'the thenar follows at 0.35');
                    livingReport.push(`thumb lean: ${THREE.MathUtils.radToDeg(turn).toFixed(1)}° towards ${button.label}, ${(caps * 1000).toFixed(1)} mm off the nearest cap (rest ${(atRest.caps * 1000).toFixed(1)} mm)`);
                }
            }
            actions.thumb.fill(0);
            actions.thumbTarget.fill(-1);
            driver.update(0, {}, 1 / 60, null, actions);
            assert.deepEqual(position.array, rest, `${tier} ${name}: back to the authored pose`);
        }
        // During a tear-off the left thumb rests.
        const gesture = createGesture();
        gesture.active = true;
        actions.thumb.fill(1);
        actions.thumbTarget[0] = COCKPIT_LAYOUT.buttons.findIndex(button => button.lean === 'right');
        actions.thumbTarget[1] = COCKPIT_LAYOUT.buttons.findIndex(button => button.lean === 'left');
        driver.update(0, {}, 1 / 60, null, actions, gesture);
        for (let i = 0; i < position.count; i++) {
            if (rest[i * 3] < 0) assert.equal(position.array[i * 3 + 2], rest[i * 3 + 2], `${tier}: the left thumb rests during a tear-off`);
        }
        assert.ok(normal.array.every(Number.isFinite));
        driver.dispose();
        material.dispose();
    }
}

// ── Tear-off gesture (visor spec F4) at every framing ───────────────────────
{
    const frustum = new THREE.Frustum();
    const toCockpit = new THREE.Matrix4();
    const scratch = new THREE.Vector3();
    const view = new THREE.Vector3();
    /** Body-frame half-width of the opening's inner edge at body z (0 past its front). */
    const edgeX = z => {
        const edge = COCKPIT_OPENING;
        if (z <= edge[0][2]) return edge[0][0];
        for (let i = 1; i < edge.length; i++) {
            if (z <= edge[i][2]) {
                const s = (z - edge[i - 1][2]) / (edge[i][2] - edge[i - 1][2]);
                return edge[i - 1][0] + (edge[i][0] - edge[i - 1][0]) * s;
            }
        }
        return 0;
    };
    /** Body-frame height of the opening's inner edge at body z, interpolated (it climbs the headrest's ramp aft of the eye). */
    const rimY = z => {
        const edge = COCKPIT_OPENING;
        if (z <= edge[0][2]) return edge[0][1];
        for (let i = 1; i < edge.length; i++) {
            if (z <= edge[i][2]) {
                const s = (z - edge[i - 1][2]) / (edge[i][2] - edge[i - 1][2]);
                return edge[i - 1][1] + (edge[i][1] - edge[i - 1][1]) * s;
            }
        }
        return edge[edge.length - 1][1];
    };
    // L3: the tub is measured on the shell's own tub mesh and the side pads
    // on the shell's own pad meshes (both follow the car's opening), the
    // pads' clearance from SIDE_PAD hung under the edge at each station.
    /** Least clearance (m) of a tucked vertex from the tub's walls, floor and bulkhead, and from a side pad. */
    const TUCK_CLEARANCE = 0.002;
    const PAD_CLEARANCE = 0.005;
    const RAYS = [[0, -1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1]].map(d => new THREE.Vector3(...d));
    /**
     * Raycasts the drawn tub (cockpit-carbon-tub, both faces) from real
     * cockpit-group points: a point inside the well hits the floor below it,
     * both side walls and the front bulkhead; the least hit distance is its
     * clearance, -1 when a ray leaves the tub (the point is outside it).
     */
    const tubProbe = cockpit => {
        const group = cockpit.group;
        group.updateMatrixWorld(true);
        const tubMesh = group.getObjectByName('cockpit-carbon-tub');
        assert.ok(tubMesh, 'the shell draws its tub');
        const toGroup = group.matrixWorld.clone().invert().multiply(tubMesh.matrixWorld);
        const tub = new THREE.Mesh(tubMesh.geometry.clone().applyMatrix4(toGroup), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
        tub.updateMatrixWorld(true);
        const raycaster = new THREE.Raycaster();
        raycaster.far = 2;
        return {
            clearance(point) {
                let least = Infinity;
                for (const direction of RAYS) {
                    raycaster.set(point, direction);
                    const [hit] = raycaster.intersectObject(tub);
                    if (!hit) return -1;
                    least = Math.min(least, hit.distance);
                }
                return least;
            },
            dispose() {
                tub.geometry.dispose();
                tub.material.dispose();
            },
        };
    };
    /**
     * Clearance of a body-frame point from the side pad on its side: how far
     * inboard of the pad's inner face, below its bottom, or ahead of or
     * behind its ends it is (the largest; negative inside the pad), and which.
     * The pad hangs SIDE_PAD.drop under the edge at every station, so its
     * bottom follows the edge down the headrest's ramp.
     */
    const padClearance = point => {
        const z = THREE.MathUtils.clamp(point.z, SIDE_PAD.fromZ, SIDE_PAD.toZ);
        const gaps = [
            ['inboard of', edgeX(z) - SIDE_PAD.width - SIDE_PAD.pillow - Math.abs(point.x)],
            ['below', rimY(z) - SIDE_PAD.drop - SIDE_PAD.height - point.y],
            ['ahead of', point.z - SIDE_PAD.toZ],
            ['behind', SIDE_PAD.fromZ - point.z],
        ];
        return gaps.reduce((best, gap) => (gap[1] > best[1] ? gap : best));
    };
    /** A cockpit-group point (drawn, virtual) as real body-frame metres: keys scale about the eye. */
    const realBody = (point, scale, target) => {
        target.copy(point).sub(EYE).divideScalar(scale).add(EYE);
        // Group = body x Ry(π) about the design eye.
        return target.set(DESIGN_EYE_BODY.x - target.x, DESIGN_EYE_BODY.y + target.y, DESIGN_EYE_BODY.z - target.z);
    };
    /**
     * The side pads as drawn (the shell's pad faces and their tops at the end
     * of the rim draw), as body-frame triangles: a view ray that meets one
     * before a glove vertex sees that vertex behind a pad.
     */
    const padTriangles = cockpit => {
        const groupToBody = new THREE.Matrix4().copy(BODY_TO_COCKPIT).invert();
        const faces = cockpit.group.getObjectByName('cockpit-side-pads').geometry;
        const rim = cockpit.group.getObjectByName('cockpit-padded-rim').geometry;
        const triangles = [];
        for (const [geometry, from] of [[faces, 0], [rim, rim.userData.padTops.start]]) {
            const position = geometry.getAttribute('position');
            for (let i = from; i + 2 < position.count; i += 3) {
                triangles.push([0, 1, 2].map(k => new THREE.Vector3().fromBufferAttribute(position, i + k).applyMatrix4(groupToBody)));
            }
        }
        return triangles;
    };
    const behindPad = (pads, from, point) => {
        ray.set(from, hit.copy(point).sub(from).normalize());
        const reach = point.distanceTo(from);
        const at = new THREE.Vector3();
        return pads.some(([a, b, c]) => ray.intersectTriangle(a, b, c, false, at) !== null && at.distanceTo(from) < reach);
    };
    const eyeBody = new THREE.Vector3(DESIGN_EYE_BODY.x - EYE.x, DESIGN_EYE_BODY.y + EYE.y, DESIGN_EYE_BODY.z - EYE.z);
    const ray = new THREE.Ray();
    const hit = new THREE.Vector3();

    /** Real body-frame positions of every vertex of `mesh` (drawn under the rig's cockpit group). */
    const bodyVertices = (rig, mesh) => {
        toCockpit.copy(rig.cockpit.group.matrixWorld).invert().multiply(mesh.matrixWorld);
        const scale = rig.cockpit.steeringWheel.scale.x;
        const position = mesh.geometry.attributes.position;
        return Array.from({ length: position.count }, (_, i) => realBody(scratch.fromBufferAttribute(position, i).applyMatrix4(toCockpit), scale, new THREE.Vector3()));
    };
    const fistWorld = (rig, geometry, matrix) => {
        const position = geometry.attributes.position;
        return Array.from({ length: position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(matrix));
    };

    /**
     * The share of the fist's picture over its resting one (rasterIds at 320
     * px, as coarse as cockpit-lighting-selftest's tear-off view, whose
     * frame-to-frame comparison counts only frames a quarter or more over
     * it); 0 while its bounding sphere is outside the frustum.
     */
    const bounds = new THREE.Sphere();
    const overRest = (rig, entry, restPicture) => {
        const fist = rig.driver.freeFist;
        if (!fist.geometry.boundingSphere) fist.geometry.computeBoundingSphere();
        frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(rig.camera.projectionMatrix, rig.camera.matrixWorldInverse));
        if (!frustum.intersectsSphere(bounds.copy(fist.geometry.boundingSphere).applyMatrix4(fist.matrixWorld))) return 0;
        const picture = regripPicture(fist, rig.camera, entry.screen[0]);
        let covered = 0;
        let shared = 0;
        for (let i = 0; i < picture.length; i++) {
            if (picture[i] < 0) continue;
            covered++;
            if (restPicture[i] >= 0) shared++;
        }
        return covered ? shared / covered : 0;
    };
    /**
     * Onto the grip level first (REGRIP_ASIDE): the pinch's offset across
     * and down from the grip (cockpit-group metres) never grows and is gone
     * once `share` (of the regrip or abort) reaches REGRIP_ASIDE. Wherever
     * it is REGRIP_LEVEL or more, the fist covers less than a quarter of its
     * resting picture (overRest), so it comes onto it level with the grip and
     * never crosses the tub wall's shadow edge there. Only those frames are
     * rasterised. `strict` false (an abort that fires with the fist already
     * over its picture, from the lower left) checks the offset alone: there
     * the light is cockpit-lighting-selftest's to measure.
     */
    const levelProbe = (rig, entry, restPicture, strict = true) => {
        const fist = rig.driver.freeFist;
        const gloves = rig.driver.hands.getObjectByName('driver-racing-gloves');
        const toGroup = new THREE.Matrix4();
        const held = new THREE.Vector3();
        const grip = new THREE.Vector3();
        let lastAside = Infinity;
        return (at, share) => {
            toGroup.copy(rig.cockpit.group.matrixWorld).invert();
            held.set(...TEAR_OFF_FILM.pinch).applyMatrix4(fist.matrixWorld).applyMatrix4(toGroup);
            grip.set(...TEAR_OFF_FILM.pinch).applyMatrix4(gloves.matrixWorld).applyMatrix4(toGroup);
            const aside = Math.hypot(held.x - grip.x, held.y - grip.y);
            assert.ok(aside <= lastAside + 1e-9, `${at}: moves back out across or down (${(aside * 1000).toFixed(1)} mm aside)`);
            lastAside = aside;
            if (share >= REGRIP_ASIDE) {
                assert.ok(aside < 1e-6, `${at}: ${(aside * 1000).toFixed(2)} mm aside of the grip after REGRIP_ASIDE`);
                return;
            }
            if (!strict || aside < REGRIP_LEVEL) return;
            const over = overRest(rig, entry, restPicture);
            if (over > 0) {
                regripReport.inView = Math.max(regripReport.inView, aside);
                regripReport.rastered++;
            }
            assert.ok(over < 0.25, `${at}: covers ${(100 * over).toFixed(0)}% of its resting picture ${(aside * 1000).toFixed(1)} mm aside of the grip`);
        };
    };

    let tuckMargin = Infinity;
    const padMargin = ['', Infinity];
    let lightChanges = 0;
    let culledFrames = 0;
    // The regrip's move aside (m): its largest offset from the grip with a
    // pixel in view, and with a quarter of its resting picture covered.
    const regripReport = { inView: 0, rastered: 0, aborts: 0, overAtStart: 0 };
    const worstTearOffBytes = [0, 0];
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'low power' : 'desktop';
        const rig = mountCockpit(lowPower);
        const { driver, tearOff, gesture, camera } = rig;
        const fist = driver.freeFist;
        const film = tearOff.film;
        const gloves = driver.hands.getObjectByName('driver-racing-gloves');
        const digits = driver.hands.getObjectByName('driver-digits');
        const legacyLeft = buildLegacyGlove(-1, { lowPower, fist: true });
        assert.equal(triangleCount(film.geometry), 40, 'the film is 40 triangles');
        assert.equal(film.renderOrder, FILM);
        assert.equal(film.material, rig.cockpit.materials.get('film'), 'the film wears the cockpit\'s film material');
        assert.equal(film.parent, fist, 'the film is held by the free fist');
        assert.equal(fist.material, rig.cockpit.materials.get('fabricFree'));
        const uniforms = rig.cockpit.materials.uniforms;
        const smear = fist.material.uniforms.uSmear.value;
        const surface = fist.material.uniforms.uSurfaceD.value;
        const rest = rig.cockpit.materials.get('fabric').uniforms.uSurfaceD.value.x;
        const pose = { shoulder: new THREE.Vector3(), elbow: new THREE.Vector3(), wrist: new THREE.Vector3() };
        const tub = tubProbe(rig.cockpit);
        const pads = padTriangles(rig.cockpit);
        const driverRoots = [driver.hands, driver.forearms];
        const wholeOffScreen = () => {
            fist.updateMatrixWorld(true);
            return offScreen(fist, camera, frustum) && (!film.visible || offScreen(film, camera, frustum));
        };

        for (const entry of VIEW_MATRIX) {
            const label = `${tier} '${entry.framing}' ${entry.screen[0].toFixed(2)}:1 ${entry.fovH}°`;
            rig.view(entry);
            gesture.active = false;
            rig.step();
            rig.step();
            assert.equal(fist.visible, false, `${label}: no free fist at rest`);
            assert.equal(film.visible, false);
            assert.equal(gloves.geometry.drawRange.start, 0);
            assert.equal(smear.lengthSq(), 0, `${label}: no smear at rest`);
            assert.equal(surface.x, rest, `${label}: uSurfaceD.x is fabric's at rest`);
            assert.equal(uniforms.uHandSides.value.x, 1);
            driver.getArmPose('left', pose);
            const lengths = [pose.upperLength, pose.foreLength];

            // t = 0: the free fist takes over exactly where the wheel held the glove.
            gesture.active = true;
            gesture.aborting = false;
            gesture.t = 0;
            rig.step();
            assert.equal(fist.visible, true, `${label}: the free fist stands in`);
            assert.equal(gloves.geometry.drawRange.start, driver.leftIndexCount, `${label}: the glove draws the right hand only`);
            assert.equal(digits.geometry.drawRange.start, driver.leftDigitIndexCount, `${label}: the digits draw the right hand only`);
            assert.equal(gloves.geometry.drawRange.count, gloves.geometry.index.count - driver.leftIndexCount);
            const attached = fistWorld(rig, legacyLeft, gloves.matrixWorld);
            const handOver = (when) => {
                const now = fistWorld(rig, fist.geometry, fist.matrixWorld);
                let worst = 0;
                for (let i = 0; i < now.length; i++) {
                    worst = Math.max(worst, now[i].applyMatrix4(camera.matrixWorldInverse).distanceTo(view.copy(attached[i]).applyMatrix4(camera.matrixWorldInverse)));
                }
                assert.ok(worst < 1e-5, `${label}: at t = ${when} the free fist is the attached glove (${worst.toExponential(2)} m off in view space)`);
            };
            handOver(0);
            assert.equal(surface.x, rest, `${label}: uSurfaceD.x is 1 at t = 0`);
            const restPicture = regripPicture(fist, camera, entry.screen[0]);

            let lastD = surface.x;
            for (let t = 0.02; t < TEAR_OFF.total; t = Math.round((t + 0.02) * 100) / 100) {
                gesture.t = t;
                const bytes = sentBytes(driverRoots, () => rig.step());
                worstTearOffBytes[Number(lowPower)] = Math.max(worstTearOffBytes[Number(lowPower)], bytes);
                assert.ok(bytes <= TEAR_OFF_UPLOAD_BUDGET[Number(lowPower)], `${label} t ${t}: a tear-off frame sends ${bytes} B`);
                // Review r3: the light placement never slides while the glove is seen.
                if (surface.x !== lastD) {
                    lightChanges++;
                    assert.ok(wholeOffScreen(), `${label} t ${t}: uSurfaceD.x moved (${lastD} → ${surface.x}) with the glove in view`);
                }
                lastD = surface.x;
                // View culling is conservative: a hidden fist is wholly out of view.
                if (!fist.visible) {
                    culledFrames++;
                    assert.ok(wholeOffScreen(), `${label} t ${t}: the free fist is culled while in view`);
                }
                // IK: the sleeve meets the free fist's wrist, the shoulder in reach, rigid bones.
                driver.getArmPose('left', pose);
                const sleeve = driver.forearms.getObjectByName('driver-left-forearm');
                const wrist = driver.hands.getObjectByName('driver-left-wrist');
                const target = scratch.copy(wrist.position).applyMatrix4(fist.matrixWorld);
                const end = sleeve.localToWorld(new THREE.Vector3(0, pose.foreLength, 0));
                assert.ok(end.distanceTo(target) < 0.001, `${label} t ${t}: the sleeve meets the free fist (${(end.distanceTo(target) * 1000).toFixed(2)} mm)`);
                assert.ok(Math.abs(pose.shoulder.distanceTo(pose.elbow) - pose.upperLength) < 0.001 / rig.cockpit.steeringWheel.scale.x,
                    `${label} t ${t}: the shoulder is in reach`);
                assert.deepEqual([pose.upperLength, pose.foreLength], lengths, `${label} t ${t}: bone lengths stay constant`);
                assert.ok(smear.length() <= TEAR_OFF_SMEAR.max + 1e-9, `${label} t ${t}: smear capped`);
                if (t >= 0.36 && t <= 0.54) {
                    assert.ok(offScreen(fist, camera, frustum), `${label}: the free fist is off screen at t ${t}`);
                }
                if (t === 0.2 || t === 0.66) assert.ok(onScreen(fist, camera), `${label}: the free fist is on screen at t ${t}`);
                if (t === 0.3) {
                    // In view on its way up: still the wheel's light, its shadow gone with it.
                    assert.equal(surface.x, rest, `${label}: a glove in view keeps the wheel's light`);
                    assert.ok(smear.lengthSq() > 0, `${label}: a reaching glove smears`);
                }
                if (t === 0.46) assert.ok(surface.x < rest, `${label}: at the helmet the glove takes its light where it is`);
                if (t >= TEAR_OFF.reach && t <= TEAR_OFF_KEYS.tuckAt && !lowPower) {
                    assert.equal(uniforms.uHandSides.value.x, 0, `${label} t ${t}: no shadow of a hand off the wheel`);
                }
                assert.equal(film.visible, t >= TEAR_OFF.return && t < TEAR_OFF.regrip, `${label} t ${t}: the film is in the hand from the return to the tuck`);
                if (t >= TEAR_OFF_KEYS.tuckAt && t <= TEAR_OFF.regrip) {
                    assert.ok(wholeOffScreen(), `${label} t ${t}: the tucked glove and film are out of view`);
                }
                if (Math.abs(t - (TEAR_OFF_KEYS.tuckAt + TEAR_OFF.regrip) / 2) < 1e-9) {
                    // L3: the tucked glove and film (P7) stay in the drawn tub and clear the side pads.
                    film.updateMatrixWorld(true);
                    const scale = rig.cockpit.steeringWheel.scale.x;
                    for (const mesh of [fist, film]) {
                        const position = mesh.geometry.attributes.position;
                        const toGroup = new THREE.Matrix4().copy(rig.cockpit.group.matrixWorld).invert().multiply(mesh.matrixWorld);
                        for (let i = 0; i < position.count; i++) {
                            const real = scratch.fromBufferAttribute(position, i).applyMatrix4(toGroup).sub(EYE).divideScalar(scale).add(EYE);
                            const inside = tub.clearance(real);
                            const body = new THREE.Vector3(DESIGN_EYE_BODY.x - real.x, DESIGN_EYE_BODY.y + real.y, DESIGN_EYE_BODY.z - real.z);
                            const rim = rimY(body.z) - body.y;
                            tuckMargin = Math.min(tuckMargin, inside, rim);
                            assert.ok(inside >= TUCK_CLEARANCE && rim >= TUCK_CLEARANCE,
                                `${label}: the tucked ${mesh.name} is inside the drawn tub (${body.toArray().map(v => v.toFixed(3))}: ${(inside * 1000).toFixed(1)} mm from its walls, floor and bulkhead, ${(rim * 1000).toFixed(1)} mm under the rim)`);
                            const [where, gap] = padClearance(body);
                            if (gap < padMargin[1]) padMargin.splice(0, 2, where, gap);
                            assert.ok(gap >= PAD_CLEARANCE, `${label}: the tucked ${mesh.name} clears the side pad (${(gap * 1000).toFixed(1)} mm ${where} it)`);
                        }
                    }
                }
                if (t >= TEAR_OFF.tuck && t <= TEAR_OFF.regrip) {
                    // On its way down no glove or film vertex in view lies behind a side pad.
                    for (const mesh of [fist, film]) {
                        mesh.updateMatrixWorld(true);
                        const world = fistWorld(rig, mesh.geometry, mesh.matrixWorld);
                        const body = bodyVertices(rig, mesh);
                        body.forEach((p, i) => {
                            const ndc = scratch.copy(world[i]).project(camera);
                            if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) return;
                            assert.ok(!behindPad(pads, eyeBody, p), `${label} t ${t}: a ${mesh.name} vertex in view is behind a side pad`);
                        });
                    }
                }
            }
            assert.equal(lastD, surface.x);
            // Both light windows lie wholly out of view, finer than the frames above.
            for (const [from, to] of [TEAR_OFF_LIGHT.away, TEAR_OFF_LIGHT.home]) {
                for (let t = from; t <= to + 1e-9; t += 0.0025) {
                    gesture.t = t;
                    rig.step();
                    assert.ok(wholeOffScreen(), `${label} t ${t.toFixed(4)}: the light moves while the glove is in view`);
                }
            }
            // REGRIP_ASIDE: across and down first, then only along the car
            // (levelProbe), the move aside in finer steps.
            {
                const probe = levelProbe(rig, entry, restPicture);
                const asideEnd = TEAR_OFF.regrip + REGRIP_ASIDE * (TEAR_OFF.total - TEAR_OFF.regrip);
                for (let t = TEAR_OFF.regrip; t < TEAR_OFF.total; t += t < asideEnd ? 0.0025 : 0.01) {
                    gesture.t = t;
                    rig.step();
                    probe(`${label} regrip t ${t.toFixed(4)}`, (t - TEAR_OFF.regrip) / (TEAR_OFF.total - TEAR_OFF.regrip));
                }
            }
            // The last frame before the gesture ends: back on the wheel.
            gesture.t = TEAR_OFF.total - 1e-9;
            rig.step();
            handOver(TEAR_OFF.total);
            assert.ok(Math.abs(surface.x - rest) < 1e-6, `${label}: uSurfaceD.x is 1 at t = ${TEAR_OFF.total}`);
            assert.ok(Math.abs(uniforms.uHandSides.value.x - 1) < 1e-6);
            gesture.t = TEAR_OFF.total;
            rig.step();
            assert.equal(fist.visible, false, `${label}: the glove is back on the wheel`);
            assert.equal(gloves.geometry.drawRange.start, 0);
            assert.equal(gloves.geometry.drawRange.count, Infinity);
            assert.equal(digits.geometry.drawRange.count, Infinity);
            assert.equal(smear.lengthSq(), 0);
            gesture.active = false;
            rig.step();

            // Aborts (ABORT_EASE): from the helmet, the return and the tuck
            // level with the grip first, like the regrip; the sleeve stays on
            // the fist. The visor freezes t and counts abortT from 0 on the
            // frame the abort fires; the hand leads it by that frame's step.
            for (const at of ABORT_LEVEL_TIMES) {
                gesture.t = at;
                gesture.active = true;
                rig.step();
                const strict = overRest(rig, entry, restPicture) < 0.25;
                if (!strict) regripReport.overAtStart++;
                gesture.aborting = true;
                const within = at < TEAR_OFF.pull ? TEAR_OFF.abortRegrip : TEAR_OFF.lateAbortRegrip;
                const probe = levelProbe(rig, entry, restPicture, strict);
                for (let a = 0; a < within - 1e-9;) {
                    const dt = a < REGRIP_ASIDE * within ? 0.005 : 0.02;
                    gesture.abortT = a;
                    rig.step(dt);
                    const where = `${label} abort at ${at} +${a.toFixed(3)} s`;
                    assert.ok(fist.visible || wholeOffScreen(), `${where}: culled while in view`);
                    probe(where, Math.min(1, (a + dt) / within));
                    driver.getArmPose('left', pose);
                    const sleeve = driver.forearms.getObjectByName('driver-left-forearm');
                    const wrist = driver.hands.getObjectByName('driver-left-wrist');
                    const reach = sleeve.localToWorld(new THREE.Vector3(0, pose.foreLength, 0));
                    assert.ok(reach.distanceTo(scratch.copy(wrist.position).applyMatrix4(fist.matrixWorld)) < 0.001, `${where}: the sleeve meets the free fist`);
                    a += dt;
                }
                regripReport.aborts++;
                gesture.abortT = within;
                rig.step();
                assert.equal(fist.visible, false, `${label}: back on the grip ${within} s after an abort at ${at} s`);
                gesture.active = false;
                gesture.aborting = false;
                gesture.abortT = 0;
                rig.step();
            }
        }

        // Abort: from anywhere, back on the grip within 0.18 s (before the
        // pull) or 0.2 s (after it), and no film.
        for (const [at, within] of [[0.25, TEAR_OFF.abortRegrip], [0.5, TEAR_OFF.lateAbortRegrip]]) {
            rig.view(VIEW_MATRIX[1]);
            gesture.active = true;
            gesture.aborting = false;
            for (let t = 0; t <= at; t += 1 / 60) {
                gesture.t = t;
                rig.step();
            }
            gesture.aborting = true;
            for (let a = 0; a < within; a += 1 / 60) {
                gesture.abortT = a;
                rig.step();
                assert.equal(film.visible, false, `${tier}: an aborted gesture drops the film`);
                assert.equal(gloves.geometry.drawRange.start, driver.leftIndexCount, `${tier}: still on the way back at ${a.toFixed(3)} s`);
                if (a >= TEAR_OFF_LIGHT.abortShare * within) assert.equal(surface.x, rest, `${tier}: the wheel's light early in an abort's regrip`);
                if (!fist.visible) assert.ok(wholeOffScreen(), `${tier}: culled while in view during an abort`);
            }
            gesture.abortT = within;
            rig.step();
            assert.equal(fist.visible, false, `${tier}: back on the grip ${within} s after an abort at ${at} s`);
            assert.equal(gloves.geometry.drawRange.start, 0);
            assert.equal(surface.x, rest);
            gesture.active = false;
            gesture.aborting = false;
            gesture.abortT = 0;
            rig.step();
        }

        // 30/60/144 Hz: the pose is a function of the gesture's time alone.
        {
            rig.view(VIEW_MATRIX[0]);
            const poses = [];
            for (const hz of [30, 60, 144]) {
                gesture.active = false;
                rig.step(1 / hz);
                gesture.active = true;
                const samples = [];
                for (let frame = 0; frame <= Math.ceil(TEAR_OFF.total * hz); frame++) {
                    gesture.t = frame / hz;
                    rig.step(1 / hz);
                    for (const mark of [1 / 3, 2 / 3, 1]) {
                        if (Math.abs(gesture.t - mark) < 1e-9) samples.push(fist.matrix.clone());
                    }
                }
                poses.push(samples);
            }
            for (const other of poses.slice(1)) {
                other.forEach((matrix, i) => {
                    assert.ok(matrix.elements.every((value, k) => Math.abs(value - poses[0][i].elements[k]) < 1e-9),
                        `${tier}: the tear-off pose at the same time agrees at 30, 60 and 144 Hz`);
                });
            }
            // An abort (straight before P2, level-first after): the pose is a
            // function of the time since it fired (abortT plus the frame).
            for (const at of [0.2, 0.6]) {
                const abortPoses = [];
                for (const hz of [30, 60, 144]) {
                    gesture.active = false;
                    gesture.aborting = false;
                    gesture.abortT = 0;
                    rig.step(1 / hz);
                    gesture.active = true;
                    gesture.t = at;
                    rig.step(1 / hz);
                    gesture.aborting = true;
                    // Times every rate lands on (1/6 s), and 30 and 60 Hz do (1/15, 0.1 s).
                    const samples = new Map();
                    for (let frame = 0; (frame + 1) / hz <= 1 / 6 + 1e-9; frame++) {
                        gesture.abortT = frame / hz;
                        rig.step(1 / hz);
                        for (const mark of [1 / 15, 0.1, 1 / 6]) {
                            if (Math.abs((frame + 1) / hz - mark) < 1e-9) samples.set(mark, fist.matrix.clone());
                        }
                    }
                    abortPoses.push(samples);
                }
                let compared = 0;
                for (const other of abortPoses.slice(1)) {
                    for (const [mark, matrix] of other) {
                        const first = abortPoses[0].get(mark);
                        assert.ok(first && matrix.elements.every((value, k) => Math.abs(value - first.elements[k]) < 1e-9),
                            `${tier}: an abort at ${at} s agrees at 30, 60 and 144 Hz, ${mark.toFixed(3)} s after it fired`);
                        compared++;
                    }
                }
                assert.equal(compared, 4, `${tier}: abort poses compared at 1/6 s (30, 60, 144 Hz) and 1/15, 0.1 s (30, 60 Hz)`);
                gesture.aborting = false;
                gesture.abortT = 0;
            }
            gesture.active = false;
            rig.step();
        }

        // Frames too long to smear, and the toss exit.
        {
            rig.view(VIEW_MATRIX[0]);
            gesture.active = true;
            gesture.t = 0.2;
            rig.step(1 / 60);
            gesture.t = 0.25;
            rig.step(0.06);
            assert.equal(smear.lengthSq(), 0, `${tier}: no smear over a frame longer than ${TEAR_OFF_SMEAR.maxDt} s`);
            gesture.active = false;
            rig.step();
            gesture.exit = 'toss';
            gesture.active = true;
            let flown = 0;
            const pinch = new THREE.Vector3();
            const origin = new THREE.Vector3();
            for (let t = 0; t < TEAR_OFF.total; t += 1 / 60) {
                gesture.t = t;
                rig.step();
                if (t > TEAR_OFF.tossRelease + 0.1 && t < TEAR_OFF.tossRelease + 0.3) {
                    assert.equal(film.visible, true, `${tier}: a tossed film flies on`);
                    film.updateMatrixWorld(true);
                    pinch.fromArray(TEAR_OFF_FILM.pinch).applyMatrix4(fist.matrixWorld);
                    flown = Math.max(flown, origin.setFromMatrixPosition(film.matrixWorld).distanceTo(pinch));
                }
                if (t >= TEAR_OFF.tossRelease + 0.4) assert.equal(film.visible, false, `${tier}: and is gone 0.4 s later`);
            }
            assert.ok(flown > 0.02, `${tier}: the tossed film leaves the hand (${(flown * 100).toFixed(1)} cm)`);
            gesture.exit = 'tuck';
            gesture.active = false;
            rig.step();
        }
        tub.dispose();
        legacyLeft.dispose();
        rig.cockpit.dispose();
    }
    assert.ok(lightChanges > 0 && culledFrames > 0, 'the light placement moved and the fist was culled somewhere');
    livingReport.push(`tear-off: the tucked glove and film are ${(tuckMargin * 1000).toFixed(0)} mm inside the drawn tub (walls, floor, bulkhead, rim), at least ${(padMargin[1] * 1000).toFixed(0)} mm ${padMargin[0]} a side pad; the light placement moved on ${lightChanges} frames, all out of view; the fist culled on ${culledFrames} frames`);
    livingReport.push(`tear-off regrip and ${regripReport.aborts} aborts from P2 on: across and down done by ${REGRIP_ASIDE * 100}% of the way back, then only along the car; seen up to ${(regripReport.inView * 1000).toFixed(0)} mm aside of the grip (the widest views), never ${REGRIP_LEVEL * 1000} mm or more aside over a quarter of its resting picture (${regripReport.rastered} frames rasterised; ${regripReport.overAtStart} aborts fired with the fist already over it, offset only)`);
    livingReport.push(`tear-off uploads: at most ${(worstTearOffBytes[0] / 1024).toFixed(1)} / ${(worstTearOffBytes[1] / 1024).toFixed(1)} KB per frame (desktop / low power)`);
    for (const lowPower of [0, 1]) {
        // With the right digits animating in the same frame (their two attributes whole).
        const material = overlay();
        const hands = createCockpitHands({ lowPower: Boolean(lowPower), material });
        const digits = hands.hands.getObjectByName('driver-digits').geometry.attributes;
        const both = worstTearOffBytes[lowPower] + digits.position.array.byteLength + digits.normal.array.byteLength;
        assert.ok(both <= LIVING_UPLOAD_BUDGET[lowPower], `${lowPower ? 'low power' : 'desktop'}: a tear-off frame with the digits sends ${both} B`);
        hands.dispose();
        material.dispose();
    }
}

// ── The film: flutter below the aliasing limit, gentle on the eye ──────────
{
    // f = min(6 + 8v/90, 0.4/dtAvg): 14 Hz at 90 m/s, capped at 12 Hz at 30 fps.
    assert.equal(filmFlutterHz(0, 1 / 60), TEAR_OFF_FILM.baseHz);
    assert.ok(Math.abs(filmFlutterHz(90, 1 / 144) - 14) < 1e-9);
    assert.ok(Math.abs(filmFlutterHz(90, 1 / 30) - 12) < 1e-9);
    for (const hz of [30, 60, 144]) assert.ok(filmFlutterHz(120, 1 / hz) <= 0.4 * hz + 1e-9, `${hz} fps: below 0.4 of the frame rate`);
    // Photosensitivity: over a flutter cycle each film vertex's reflection stays
    // within ±20% of its own (the edges are brighter, but steady).
    const rig = mountCockpit(false);
    rig.view(VIEW_MATRIX[1]);
    rig.cockpit.materials.uniforms.uSkyRadiance.value.setRGB(1, 1, 1);
    rig.gesture.active = true;
    rig.gesture.filmDirt = 0;
    const color = rig.tearOff.film.geometry.attributes.color;
    const low = new Float64Array(color.count).fill(Infinity);
    const high = new Float64Array(color.count);
    rig.telemetry.speedMs = 80;
    for (let frame = 0; frame < 60; frame++) {
        // One pose (t holds), the flutter runs on with the frames.
        rig.gesture.t = 0.7;
        rig.step();
        for (let i = 0; i < color.count; i++) {
            const alpha = color.getW(i);
            assert.ok(alpha >= 0.1 - 1e-6 && alpha <= 1, 'film alpha 0.1..1');
            low[i] = Math.min(low[i], color.getX(i));
            high[i] = Math.max(high[i], color.getX(i));
        }
    }
    let worst = 1;
    for (let i = 0; i < color.count; i++) worst = Math.max(worst, high[i] / low[i]);
    assert.ok(worst <= 1.2 / 0.8 + 1e-6, `the film's reflection flickers ${worst.toFixed(2)}x at most per vertex (±20%)`);
    // Its long edges catch the light: brighter than the strip's middle.
    const middle = Math.floor(color.count / 2);
    assert.ok(low[0] > high[middle], 'the film\'s edges are brighter than its middle');
    assert.ok(Math.abs(rig.tearOff.flutterHz - filmFlutterHz(80, 1 / 60)) < 1e-9, `the film flutters at filmFlutterHz (${rig.tearOff.flutterHz.toFixed(2)} Hz at 80 m/s, 60 fps)`);
    rig.cockpit.dispose();
}

// ── Per-frame cost: no allocations while digits, thumbs and a tear-off run ──
{
    const self = fileURLToPath(import.meta.url);
    // Steady: 20,000-frame chunks put the noise floor near 0.1 B/frame, so
    // one HeapNumber every ~16 frames fails. Start: one tear-off per 2,000
    // frames bounds the gesture's cold start (and that coarser noise).
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    const start = probeAllocations(self, 'start');
    assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
    assert.ok(clean < 1, `hands + tear-off update allocates ${clean.toFixed(2)} B/frame`);
    assert.ok(start < 4, `a tear-off's start allocates ${(start * PROBE.start.frames).toFixed(0)} B (${start.toFixed(2)} B/frame over one gesture)`);
    const frame = probeFrame(false, PROBE.clean.frames);
    for (let i = 0; i < 2000; i++) frame(i);
    const started = process.hrtime.bigint();
    const calls = 5000;
    for (let i = 0; i < calls; i++) frame(i);
    const micro = Number(process.hrtime.bigint() - started) / 1000 / calls;
    livingReport.push(`hands + tear-off update ${micro.toFixed(1)} µs/frame while everything animates (${clean.toFixed(2)} B/frame steady; ${(start * PROBE.start.frames).toFixed(0)} B per tear-off incl. its start)`);
}

console.log(`  ${[...sliceReport, ...livingReport].join('\n  ')}`);

/**
 * One animated frame of the driver: digits and thumbs sweeping, a tear-off
 * cycling through its whole timeline, on a desktop rig hung from a camera
 * (the arms' frustum test runs too). The digits and the gesture move every
 * frame, so every rewrite and upload path is exercised.
 *
 * @param {boolean} leak
 * @param {number} frames One whole tear-off takes this many calls
 * @returns {(i: number) => void}
 */
function probeFrame(leak, frames) {
    const materials = createCockpitMaterials();
    const driver = createCockpitHands({ materials });
    const group = new THREE.Group();
    const wheel = new THREE.Group();
    group.add(wheel);
    wheel.add(driver.hands);
    group.add(driver.forearms);
    const camera = new THREE.PerspectiveCamera(onboardVerticalFov(75, 16 / 9, true), 16 / 9, 0.045, 2000);
    camera.add(group);
    const pitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), CHASE_TUNING.onboardPitch);
    group.quaternion.copy(pitch);
    group.position.set(ONBOARD_EYE.side, -ONBOARD_EYE.lift, ONBOARD_EYE.forward).applyQuaternion(pitch);
    wheel.scale.setScalar(1.16);
    wheel.position.set(0, -0.2, -0.62);
    driver.forearms.position.copy(wheel.position);
    driver.forearms.scale.copy(wheel.scale);
    camera.updateMatrixWorld(true);
    const tearOff = createTearOff({ hands: driver, materials });
    const actions = createActionOutputs(COCKPIT_LAYOUT.buttons.length);
    const gesture = createGesture();
    const telemetry = { gLat: 8, gLong: -12, speedMs: 70 };
    const kept = new Array(64).fill(null);
    const right = COCKPIT_LAYOUT.buttons.findIndex(button => button.lean === 'right');
    // Per-frame inputs from tables: the probe measures the rig, not its caller.
    const phases = Float64Array.from({ length: 90 }, (_, k) => k / 90);
    // One whole tear-off per probe chunk: the gesture's start runs once
    // (cold code), every other frame is the steady timeline.
    const times = Float64Array.from({ length: frames }, (_, k) => k * (TEAR_OFF.total - 0.02) / frames);
    const turns = Float64Array.from({ length: 628 }, (_, k) => Math.sin(k * 0.01));
    return i => {
        const phase = phases[i % 90];
        actions.digits[DIGIT.R_INDEX] = phase;
        actions.digits[DIGIT.L_RING] = 1 - phase;
        actions.thumb[0] = phase;
        actions.thumb[1] = phase;
        actions.thumbTarget[0] = right;
        gesture.active = true;
        gesture.t = times[i % frames];
        wheel.rotation.z = turns[i % 628];
        // The hands read the wheel's turn from its transform; a double argument
        // would be boxed by this caller, not by the rig.
        tearOff.update(gesture, telemetry, 1 / 60, camera);
        driver.update(0, telemetry, 1 / 60, camera, actions, gesture);
        if (leak) kept[i & 63] = { i };
    };
}

console.log('Cockpit hands: grip-true gloves, digits (the legacy glove at rest, curl round the grip, never over the bare shell), thumb lean, tear-off gesture (hand-over, off screen at the tab, IK, tuck inside the drawn tub clear of the pads, light placement only out of view, regrip level with the grip over its picture, conservative view culling, abort, 30/60/144 Hz, uploads), film, two-bone arms, colourways, budgets, frustum culling, no allocations and resource ownership pass.');
