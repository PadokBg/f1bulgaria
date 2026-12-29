/**
 * Cockpit and car shadows (ultra U2, U-SHADOW): cockpitLighting's S0/S1/S4/S5
 * and P0/D6 rig fields, the shade probe (cockpitShadeProbe.js) and the
 * car-light patch (carLightPatch.js), on the CPU and on the GPU.
 *
 * CPU:
 *   - setLowShading's object form: the define set per tier, the rescue tier
 *     and the boolean form add nothing, lowPower stays Gouraud, a CPU-only
 *     change (S0) needs no warm-up;
 *   - S1 (the descriptor source and the culling are halo-occluders-selftest's):
 *     max-combine at hoop joint B (not the product), the penumbra law through
 *     the cockpit's own uniforms, the helmet on the live
 *     head, the sun before the tunnel blend, the sun share (day, tunnel,
 *     night);
 *   - S0: the key's sun part and uCarSunK follow the road's cloudShadowAt
 *     within ±0.01 (a real surface controller); tiers that skip it;
 *   - P0 / D6: the lit tunnel's cockpit is today's scaled by the bore's
 *     darkening (TUNNEL_LIGHT.cockpitScale[0]), lamps in the LED colour; no
 *     second wet loss under weatherLit;
 *   - S4: the overhead test against decor's underOverhead, eased; the bounce
 *     split; shadeReference with world = 1 and groundLit = 1 equals the
 *     pre-wave reference; shade goes bluer;
 *   - the probe's look-ahead guard (the CPU twin of its GLSL): at 300 km/h,
 *     30, 60 and 144 fps, forests with 12 m and 5 m gaps flash at most 3
 *     times in any second; thin casters (0.6 m every 12 m, 0.3–0.8 m trunks
 *     every 6–15 m, 100–300 km/h) never swing the cockpit's world shade by
 *     more than 0.3 three times in a second; with the look-ahead blind, the
 *     raw shade's own dip rate still bounds them; a single and a double bridge
 *     stay unguarded; 30/60/144 Hz agree, and 144 Hz is no harsher than 60;
 *     a 0.15 m bar at speed never blacks a frame;
 *   - the self-reject (car-box exit) within ±5 cm over 64 × 12 rays;
 *   - a double render does not step; the grid, ring and lens are taken one
 *     frame's travel ahead over a shutter of at least 1/60 s; the cockpit
 *     reads a lit texel until the probe has run since its last restart;
 *     the per-frame path allocates nothing;
 *   - V8 element kinds (a child with --allow-natives-syntax): the probe's
 *     setCarBox and the cockpit's hand proxy read generic descriptor arrays
 *     by component, so three's Matrix4 elements stay PACKED_DOUBLE (one
 *     generic array through Vector3.fromArray turned every matrix in the game
 *     generic: +70 KB of garbage a frame).
 *
 * GPU (headless Chromium/SwiftShader, scripts/game/lib/gpu-harness.mjs):
 *   - every new cockpit program links and draws (tiers H, L, P+flag, and R
 *     and the boolean form unchanged), both probe passes, the car-light patch
 *     with and without clear coat and sheen;
 *   (the car-light patch's own GPU checks are car-light-patch-selftest's);
 *   - the pillar stripe runs unbroken from the pillar foot (car-light patch on
 *     the body) into the cockpit (the cockpit shader) at FOV 75 and 90, on the
 *     11- and 6-piece sets, and both sides match the CPU twin;
 *   - the probe on a real shadow map: an enclosing caster (the car's own,
 *     front faces in the map, a plate inside it) does not darken, a bridge
 *     does, a 0.15 m bar at 300 km/h never gives a black frame, a double
 *     render does not step, the lens texel, the look-ahead guard in a forest
 *     at 300 km/h and over thin posts at 144 fps (≤ 3 flashes in any second);
 *     a created but never-run probe (the warm-up's compile included) and a
 *     restarted one read lit, so the first onboard frame is not darkened.
 *
 *   node scripts/game/cockpit-shadows-selftest.mjs [--gpu | --no-gpu] [--evidence DIR]
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import {
    LIGHT_TUNING, TUB_OPENING, cockpitShadowFeatures, createCockpitLighting, shadeReference,
} from '../../resources/js/game/cockpitLighting.js';
import { ONBOARD_EYE } from '../../resources/js/game/cockpitFraming.js';
import {
    HALO_MAX_FULL, HALO_MAX_LOW, HALO_SUN_SPREAD, capsuleOcclusion, createHaloOccluderSet, haloVisibility,
} from '../../resources/js/game/haloOccluders.js';
import {
    CAR_SHADOW_BOX, COCKPIT_SHADOW_GLSL, SHADE_PROBE_TUNING, carBoxExit, countDips, createProbeCell, createShadeProbe, lookAheadSamples,
    shutterShade, stepProbeReference, underFootprints,
} from '../../resources/js/game/cockpitShadeProbe.js';
import { createCarLightUniforms, updateCarLight } from '../../resources/js/game/carLightPatch.js';
import { TUNNEL_LIGHT } from '../../resources/js/game/tunnelLight.js';
import { underOverhead } from '../../resources/js/game/decor.js';
import { applySurfaceShaders } from '../../resources/js/game/surfaceShader.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { ROOT, encodePng, runGpuHarness } from './lib/gpu-harness.mjs';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const args = process.argv.slice(2);
const evidenceAt = args.indexOf('--evidence');
const EVIDENCE = evidenceAt >= 0 ? args[evidenceAt + 1] : null;
const close = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} vs ${b}`);
const luminance = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const sunDirection = (elevation, azimuth) => {
    const e = (elevation * Math.PI) / 180;
    const a = (azimuth * Math.PI) / 180;
    return new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e));
};
const EYE = new THREE.Vector3(-ONBOARD_EYE.side, ONBOARD_EYE.lift, -ONBOARD_EYE.forward);
/** The U2 GLSL bundle Game loads lazily and hands to setLowShading. */
const glsl = COCKPIT_SHADOW_GLSL;

/** A cockpit lighting in an identity group (group frame = world), the camera at the nominal eye. */
function mount({ lowPower = false, shading = { low: false, tier: 'H', visualsV2: false, glsl } } = {}) {
    const lighting = createCockpitLighting({ lowPower });
    lighting.setLowShading(shading);
    const group = new THREE.Group();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 100);
    camera.position.copy(EYE);
    camera.updateMatrixWorld(true);
    const context = { camera, group, steeringWheel: null, telemetry: null };
    return { lighting, group, camera, context, u: lighting.uniforms };
}

function dayRig(extra = {}) {
    return {
        sunDirection: sunDirection(35, 0),
        sunColor: new THREE.Color(2.2, 2.1, 1.9),
        hemisphereSky: new THREE.Color(0.35, 0.42, 0.55),
        hemisphereGround: new THREE.Color(0.12, 0.11, 0.1),
        environmentIntensity: 0.5,
        tunnel: 0,
        wet: 0,
        night: 0,
        halo: createHaloOccluderSet(),
        ...extra,
    };
}

function settle({ lighting, context }, rig, frames = 240, dt = 1 / 60) {
    for (let i = 0; i < frames; i++) lighting.update(rig, context, dt);
}

// The allocation probe's child process: only the per-frame path, no checks.
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

// The element-kind probe's child process (node --allow-natives-syntax).
const ELEMENTS_KIND_FLAG = '--elements-kind-probe';
if (process.argv[2] === ELEMENTS_KIND_FLAG) {
    console.log(JSON.stringify(elementsKindProbe(process.argv[3])));
    process.exit(0);
}

// ── setLowShading object semantics ───────────────────────────────────────

check('setLowShading: the boolean form and the rescue tier add no define; desktop tiers the halo (11 / 6) and the probe; phones only with the flag', () => {
    const base = cockpitShadowFeatures(false);
    assert.deepEqual({ ...base }, { low: false, halo: 0, probe: false, worldLow: false, fill: false, cloud: true, glsl: null });
    // The GLSL arrives with the lazy bundle: without it the object form compiles nothing new.
    assert.equal(cockpitShadowFeatures({ low: false, tier: 'H', visualsV2: true }).halo, 0, 'no bundle, no halo');
    assert.equal(cockpitShadowFeatures({ low: false, tier: 'H', visualsV2: true, glsl }).glsl, glsl);
    assert.equal(cockpitShadowFeatures(true).low, true);
    for (const low of [false, true]) {
        const rescue = cockpitShadowFeatures({ low, tier: 'R', visualsV2: true, glsl });
        assert.deepEqual([rescue.halo, rescue.probe, rescue.worldLow, rescue.fill], [0, false, false, false], 'R: nothing new');
        assert.equal(rescue.cloud, true, 'R: S0 is CPU-only and allowed');
    }
    for (const tier of ['L', 'M', 'H', 'U']) {
        for (const low of [false, true]) {
            const f = cockpitShadowFeatures({ low, tier, visualsV2: false, glsl });
            assert.deepEqual([f.low, f.halo, f.probe, f.worldLow, f.fill], [low, low ? HALO_MAX_LOW : HALO_MAX_FULL, true, false, true], `${tier} low=${low}`);
        }
    }
    const phone = cockpitShadowFeatures({ low: true, tier: 'P', visualsV2: true, glsl }, true);
    assert.deepEqual([phone.low, phone.halo, phone.probe, phone.worldLow, phone.fill, phone.cloud], [true, HALO_MAX_LOW, false, true, true, true]);
    const phoneOff = cockpitShadowFeatures({ low: true, tier: 'P', visualsV2: false, glsl }, true);
    assert.deepEqual([phoneOff.halo, phoneOff.worldLow, phoneOff.fill, phoneOff.cloud], [0, false, false, false], 'P without the flag: today\'s programs, no S0');
    assert.equal(cockpitShadowFeatures({ low: false, tier: 'H', glsl }, true).low, true, 'lowPower forces Gouraud');

    // Materials: the defines follow; the rescue and boolean programs are the pre-wave ones.
    const legacy = createCockpitLighting();
    const legacyMaterial = legacy.createSurfaceMaterial('carbon', { twill: true });
    legacy.setLowShading(true);
    const legacyDefines = { ...legacyMaterial.defines };
    for (const shading of [{ low: true, tier: 'R', visualsV2: true, glsl }, { low: true, tier: 'R', visualsV2: false, glsl }]) {
        const lighting = createCockpitLighting();
        const material = lighting.createSurfaceMaterial('carbon', { twill: true });
        assert.equal(lighting.setLowShading(shading), true);
        assert.deepEqual(Object.entries(material.defines), Object.entries(legacyDefines), 'R: exactly the boolean form\'s defines, in order');
        assert.equal(material.vertexShader, legacyMaterial.vertexShader);
        assert.equal(material.fragmentShader, legacyMaterial.fragmentShader);
    }
    const lighting = createCockpitLighting();
    const material = lighting.createSurfaceMaterial('rubber');
    assert.equal(lighting.setLowShading({ low: false, tier: 'H', visualsV2: true, glsl }), true);
    assert.deepEqual(Object.keys(material.defines), ['TWILL_ALBEDO_MEAN', 'COCKPIT_HALO', 'HALO_MAX', 'COCKPIT_SHADE_PROBE', 'COCKPIT_FILL']);
    assert.equal(material.defines.HALO_MAX, '11');
    assert.equal(lighting.setLowShading({ low: false, tier: 'U', visualsV2: true, glsl }), false, 'H → U compiles nothing new');
    assert.equal(lighting.setLowShading({ low: true, tier: 'M', visualsV2: true, glsl }), true);
    assert.equal(material.defines.HALO_MAX, '6');
    assert.ok('COCKPIT_LOW' in material.defines);
    // The U2 GLSL is injected once per anchor; the pre-wave source carries none of it.
    for (const [key, code] of Object.entries(glsl)) {
        if (typeof code !== 'string') continue;
        const stage = key.startsWith('vertex') ? material.vertexShader : material.fragmentShader;
        assert.equal(stage.split(code).length - 1, 1, `${key} injected once`);
    }
    assert.ok(!legacyMaterial.fragmentShader.includes('COCKPIT_HALO') && !legacyMaterial.vertexShader.includes('COCKPIT_WORLD_LOW'), 'the pre-wave source has no U2 code at all');
    const born = lighting.createSurfaceMaterial('fabric');
    assert.deepEqual({ ...born.defines, TWILL_ALBEDO_MEAN: 0 }, { ...material.defines, TWILL_ALBEDO_MEAN: 0 }, 'a later material is born on the current tier');
    assert.equal(lighting.setLowShading(false), true, 'back to the boolean form');
    assert.deepEqual(Object.keys(material.defines), ['TWILL_ALBEDO_MEAN']);
    assert.equal(material.vertexShader, legacyMaterial.vertexShader, 'and to the pre-wave source');
    assert.equal(material.fragmentShader, legacyMaterial.fragmentShader);
    const phoneLighting = createCockpitLighting({ lowPower: true });
    assert.equal(phoneLighting.setLowShading({ low: true, tier: 'P', visualsV2: false, glsl }), false, 'a phone without the flag: nothing to compile');
    assert.equal(phoneLighting.setLowShading({ low: true, tier: 'P', visualsV2: true, glsl }), true);
    lighting.dispose();
    phoneLighting.dispose();
    legacy.dispose();
});

// ── S1: the halo from descriptors, culled, max-combined ──────────────────

check('max-combine at hoop joint B: the union is the larger occlusion, not the product, through the cockpit\'s own uniforms', () => {
    const m = mount();
    const rig = dayRig({ sunDirection: sunDirection(88, 0) });
    settle(m, rig, 3);
    const u = m.u;
    // Joint B (hoopFront/hoopSide, left) straight below, nudged to where both pieces half-shade.
    const set = createHaloOccluderSet();
    const k = 3;
    const B = [set.b[k * 4], set.b[k * 4 + 1], set.b[k * 4 + 2]];
    const l = [u.uSunDirGroup.value.x, u.uSunDirGroup.value.y, u.uSunDirGroup.value.z];
    let best = null;
    for (let dx = -0.04; dx <= 0.04; dx += 0.0005) {
        for (let dz = -0.04; dz <= 0.04; dz += 0.0005) {
            const p = [B[0] + dx, -0.01, B[2] + dz];
            const o1 = capsuleOcclusion(p, l, set.a, set.b, set.c, 1, HALO_SUN_SPREAD, 3);
            const o2 = capsuleOcclusion(p, l, set.a, set.b, set.c, 1, HALO_SUN_SPREAD, 5);
            const score = Math.abs(o1 - 0.5) + Math.abs(o2 - 0.5);
            if (!best || score < best.score) best = { p, o1, o2, score };
        }
    }
    assert.ok(best.o1 > 0.3 && best.o2 > 0.3, `both pieces partly shade the joint point (${best.o1.toFixed(2)}, ${best.o2.toFixed(2)})`);
    const view = { a: u.uHaloA.value, b: u.uHaloB.value, c: u.uHaloC.value, count: u.uHaloCount.value, helmet: [0, 0, 0, 0], helmetRadii: [1, 1, 1], sunSpread: u.uSunSpread.value };
    const vis = haloVisibility(best.p, l, 1, view);
    close(vis, 1 - Math.max(best.o1, best.o2), 1e-9, 'max-combine');
    assert.ok(Math.abs(vis - (1 - best.o1) * (1 - best.o2)) > 0.05, 'not the product');
    m.lighting.dispose();
});

check('penumbra through the cockpit uniforms: 10–90 % width of the pillar stripe on the wheel plane = 0.61·spread·max(t, floor) (±30 %)', () => {
    for (const elevation of [25, 40, 60]) {
        const m = mount();
        settle(m, dayRig({ sunDirection: sunDirection(elevation, 0) }), 3);
        const u = m.u;
        const view = { a: u.uHaloA.value, b: u.uHaloB.value, c: u.uHaloC.value, count: u.uHaloCount.value, helmet: [0, 0, 0, 0], helmetRadii: [1, 1, 1], sunSpread: u.uSunSpread.value };
        const l = u.uSunDirGroup.value.toArray();
        // In the plane the wheel takes its light in (the P26's real wheel,
        // 0.18 m behind the opening's front edge), at the height whose ray to
        // the sun meets the pillar halfway up (pillarUpper's top to
        // pillarLower's foot), clear of the junction and the hoop.
        const pillar = createHaloOccluderSet();
        const z = TUB_OPENING.front + LIGHT_TUNING.wheelSetback;
        const middle = [(pillar.a[1] + pillar.b[4 + 1]) / 2, (pillar.a[2] + pillar.b[4 + 2]) / 2];
        const y = middle[0] - (l[1] / l[2]) * (middle[1] - z);
        const profile = [];
        for (let x = -0.05; x <= 0.0; x += 0.00002) profile.push([x, haloVisibility([x, y, z], l, 1, view)]);
        const at = (level) => profile.find(([, v]) => v <= level)[0];
        const width = at(0.1) - at(0.9);
        // Distance along the sun from the wheel plane to the pillar's axis (both in the x = 0 plane).
        const set = createHaloOccluderSet();
        const k = 1;
        const [ay, az, by, bz] = [set.a[k * 4 + 1], set.a[k * 4 + 2], set.b[k * 4 + 1], set.b[k * 4 + 2]];
        const slope = (bz - az) / (by - ay);
        const cot = -l[2] / l[1];
        const yHit = (z - az + slope * ay + cot * y) / (slope + cot);
        const t = (yHit - y) / l[1];
        const expected = 0.61 * HALO_SUN_SPREAD * Math.max(t, 0.0008 / (0.5 * HALO_SUN_SPREAD));
        assert.ok(t > 0.05 && t < 1, `the pillar is ${t.toFixed(3)} m up the sun`);
        assert.ok(Math.abs(width / expected - 1) < 0.3, `sun ${elevation}°: ${(width * 1000).toFixed(2)} mm vs ${(expected * 1000).toFixed(2)} mm (t ${t.toFixed(3)} m)`);
        m.lighting.dispose();
    }
});

check('the helmet rides the live head (within 30 cm), the halo is tested along the sun before the tunnel blend, and the sun share follows day, tunnel and night', () => {
    const m = mount();
    const rig = dayRig();
    settle(m, rig, 5);
    const u = m.u;
    const helmet = createHaloOccluderSet().helmet;
    close(u.uHelmet.value.x, helmet[0], 1e-6, 'at rest the helmet is the design one');
    close(u.uHelmet.value.w, 1, 0, 'strength by day');
    m.camera.position.set(EYE.x + 0.012, EYE.y - 0.006, EYE.z + 0.02);
    m.camera.updateMatrixWorld(true);
    m.lighting.update(rig, m.context, 1 / 60);
    close(u.uHelmet.value.x - helmet[0], 0.012, 1e-6, 'x follows the head');
    close(u.uHelmet.value.y - helmet[1], -0.006, 1e-6, 'y follows the head');
    close(u.uHelmet.value.z - helmet[2], 0.02, 1e-6, 'z follows the head');
    m.camera.position.set(EYE.x + 2, EYE.y, EYE.z);
    m.camera.updateMatrixWorld(true);
    m.lighting.update(rig, m.context, 1 / 60);
    close(u.uHelmet.value.x, helmet[0], 1e-6, 'a camera far from the eye is not a head');
    m.camera.position.copy(EYE);
    m.camera.updateMatrixWorld(true);
    close(u.uSunShare.value, 1, 1e-9, 'open day: the whole key is the sun');
    // Tunnel: the key turns to the lamps, the halo still tests the sun and weighs it out.
    rig.tunnel = 1;
    settle(m, rig, 240);
    assert.ok(u.uKeyDirGroup.value.y > 0.999, 'the key is overhead in the tunnel');
    const sun = rig.sunDirection;
    assert.ok(u.uSunDirGroup.value.distanceTo(sun) < 1e-6, 'uSunDirGroup stays the sun');
    assert.ok(u.uSunShare.value < 0.01, `the sun's share in the tunnel (${u.uSunShare.value.toFixed(4)})`);
    rig.tunnel = 0;
    rig.night = 1;
    settle(m, rig, 240);
    assert.equal(u.uHaloCount.value, 0, 'night: no halo pieces (a floodlight aggregate casts no hard halo)');
    assert.equal(u.uHelmet.value.w, 0, 'night: no helmet');
    m.lighting.dispose();
});

// ── S0: cloud parity ─────────────────────────────────────────────────────

const monza = (() => {
    const data = JSON.parse(readFileSync(join(ROOT, 'public', 'game-tracks', 'monza.json'), 'utf8'));
    const circuit = circuitFor('monza');
    return { track: prepareTrack(data, circuit), circuit };
})();

check('S0: the cockpit key\'s sun part and the car\'s uCarSunK follow the road\'s cloudShadowAt within ±0.01 (a real surface controller)', () => {
    const size = 16;
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
        data[i * 4] = 255;
        data[i * 4 + 3] = (i * 53) % 256;
    }
    const cloud = new THREE.DataTexture(data, size, size);
    const material = new THREE.MeshStandardMaterial();
    const controller = applySurfaceShaders({ asphalt: material }, monza.track, monza.circuit, { cloudTexture: cloud, cloudStrength: 0.7 });
    controller.uniforms.uCloudOffset.value.set(0.021, -0.13);
    const m = mount();
    const carLight = createCarLightUniforms({ cockpit: m.u });
    const rig = dayRig();
    settle(m, rig, 10);
    const clear = luminance(m.u.uKeyColor.value);
    let tested = 0;
    for (let n = 0; n < 40; n++) {
        const x = (n * 131.7) % 1600 - 800;
        const z = (n * 71.3) % 1400 - 700;
        const k = controller.cloudShadowAt(x, z);
        rig.cloudK = k;
        settle(m, rig, 240);
        close(luminance(m.u.uKeyColor.value) / clear, k, 0.01, `cockpit key at (${x.toFixed(0)}, ${z.toFixed(0)})`);
        updateCarLight(carLight, true, 0, k, 1);
        close(carLight.uCarSunK.value, k, 1e-12, 'uCarSunK');
        tested += k < 0.95 ? 1 : 0;
    }
    assert.ok(tested >= 5, `some points under cloud (${tested})`);
    // The tunnel lamps are not the sun: clouds leave them alone.
    rig.cloudK = 0.5;
    rig.tunnel = 1;
    settle(m, rig, 400);
    const tunnelDim = luminance(m.u.uKeyColor.value);
    rig.cloudK = 1;
    settle(m, rig, 400);
    close(tunnelDim, luminance(m.u.uKeyColor.value), 1e-6, 'in the tunnel the key ignores the clouds');
    // A phone without the flag ignores cloudK (S0 there is flag-gated).
    const phone = mount({ lowPower: true, shading: { low: true, tier: 'P', visualsV2: false, glsl } });
    const phoneRig = dayRig();
    settle(phone, phoneRig, 10);
    const phoneClear = luminance(phone.u.uKeyColor.value);
    phoneRig.cloudK = 0.5;
    settle(phone, phoneRig, 60);
    close(luminance(phone.u.uKeyColor.value), phoneClear, 1e-9, 'P without the flag: no S0');
    const rescue = mount({ shading: { low: true, tier: 'R', visualsV2: false, glsl } });
    const rescueRig = dayRig({ cloudK: 0.5 });
    settle(rescue, rescueRig, 240);
    const rescueDim = luminance(rescue.u.uKeyColor.value);
    rescueRig.cloudK = 1;
    settle(rescue, rescueRig, 240);
    close(rescueDim / luminance(rescue.u.uKeyColor.value), 0.5, 0.01, 'R: S0 through the rig (CPU only)');
    controller.dispose();
    for (const x of [m, phone, rescue]) x.lighting.dispose();
});

// ── P0 and D6 ────────────────────────────────────────────────────────────

check('P0 tunnelLit: the cockpit\'s tunnel is today\'s scaled by the bore\'s darkening (TUNNEL_LIGHT.cockpitScale[0]), lamps in the LED colour; D6 weatherLit: no second wet loss on the key', () => {
    const m = mount();
    const rig = dayRig({ tunnel: 1, tunnelLit: true });
    settle(m, rig, 600);
    const lit = {
        key: m.u.uKeyColor.value.clone(),
        up: luminance(m.u.uAmbientUp.value),
        down: luminance(m.u.uAmbientDown.value),
        sky: luminance(m.u.uSkyRadiance.value),
        tub: luminance(m.u.uTubRadiance.value),
        driver: luminance(m.u.uDriverRadiance.value),
    };
    const lampLuma = 0.2126 * LIGHT_TUNING.tunnelKey[0] + 0.7152 * LIGHT_TUNING.tunnelKey[1] + 0.0722 * LIGHT_TUNING.tunnelKey[2];
    assert.deepEqual(lit.key.toArray().map((v) => +v.toFixed(5)), TUNNEL_LIGHT.color.map((v) => +(v * lampLuma * TUNNEL_LIGHT.cockpitScale[0]).toFixed(5)), 'the key: today\'s lamp luminance, LED colour, scaled');
    rig.tunnelLit = false;
    settle(m, rig, 600);
    assert.deepEqual(m.u.uKeyColor.value.toArray().map((v) => +v.toFixed(4)), LIGHT_TUNING.tunnelKey.map((v) => +v.toFixed(4)), 'without tunnelLit: today\'s constants');
    const today = {
        up: luminance(m.u.uAmbientUp.value),
        down: luminance(m.u.uAmbientDown.value),
        sky: luminance(m.u.uSkyRadiance.value),
        tub: luminance(m.u.uTubRadiance.value),
        driver: luminance(m.u.uDriverRadiance.value),
    };
    // Every term (the leftover sky, the floor, the bounce, the reflections) by the same ratio: today's balance.
    for (const name of ['up', 'down', 'sky', 'tub', 'driver']) {
        close(lit[name] / today[name], TUNNEL_LIGHT.cockpitScale[0], 2e-3, `${name}: lit / today`);
    }
    // Outside a tunnel the switch changes nothing.
    const open = dayRig({ tunnel: 0, tunnelLit: true });
    settle(m, open, 600);
    const openLit = [luminance(m.u.uKeyColor.value), luminance(m.u.uAmbientUp.value), luminance(m.u.uAmbientDown.value)];
    open.tunnelLit = false;
    settle(m, open, 600);
    assert.deepEqual(openLit, [luminance(m.u.uKeyColor.value), luminance(m.u.uAmbientUp.value), luminance(m.u.uAmbientDown.value)], 'open road: identical');
    const dry = dayRig({ wet: 1 });
    settle(m, dry, 600);
    const lossy = luminance(m.u.uKeyColor.value);
    dry.weatherLit = true;
    settle(m, dry, 600);
    close(lossy / luminance(m.u.uKeyColor.value), 1 - LIGHT_TUNING.wetKeyLoss, 1e-6, 'weatherLit drops the cockpit\'s own wet loss');
    m.lighting.dispose();
});

check('D6 shadow.intensity: the phone cockpit\'s sun-map tap is weighted by the light\'s shadow.intensity (clamped), as three weights the road\'s', () => {
    const phone = mount({ lowPower: true, shading: { low: true, tier: 'P', visualsV2: true, glsl } });
    const sun = new THREE.DirectionalLight(0xffffff, 1);
    sun.castShadow = true;
    sun.shadow.map = { texture: new THREE.Texture() };
    const rig = dayRig({ shadowLight: sun });
    settle(phone, rig, 2);
    assert.equal(phone.u.uWorldShadow.value.w, 1, 'intensity 1: the whole map');
    sun.shadow.intensity = 0.35;
    settle(phone, rig, 1);
    close(phone.u.uWorldShadow.value.w, 0.35, 1e-7, 'intensity 0.35');
    sun.shadow.intensity = 3;
    settle(phone, rig, 1);
    assert.equal(phone.u.uWorldShadow.value.w, 1, 'clamped to 1');
    sun.shadow.intensity = -1;
    settle(phone, rig, 1);
    assert.equal(phone.u.uWorldShadow.value.w, 0, 'clamped to 0');
    sun.shadow.map = null;
    sun.shadow.intensity = 1;
    settle(phone, rig, 1);
    assert.equal(phone.u.uWorldShadow.value.w, 0, 'no map: no tap');
    phone.lighting.dispose();
});

// ── S4 fill ──────────────────────────────────────────────────────────────

check('S4: the overhead test equals decor\'s underOverhead and eases over 0.1 s; the sky ambient drops by worldShadeSky; the bounce is split out', () => {
    let seed = 9;
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const footprints = [];
    for (let i = 0; i < 6; i++) {
        const angle = random() * Math.PI * 2;
        footprints.push({ x: random() * 100 - 50, z: random() * 100 - 50, dirX: Math.cos(angle), dirZ: Math.sin(angle), halfAlong: 2 + random() * 8, halfAcross: 5 + random() * 10, bottom: 5, top: 6 });
    }
    for (let i = 0; i < 20000; i++) {
        const x = random() * 120 - 60;
        const z = random() * 120 - 60;
        assert.equal(underFootprints(footprints, x, z), footprints.some((f) => underOverhead(f, x, z)));
    }
    assert.equal(underFootprints(null, 0, 0), false);
    const m = mount();
    const over = [{ x: 0, z: 0, dirX: 1, dirZ: 0, halfAlong: 5, halfAcross: 8, bottom: 6, top: 7 }];
    const rig = dayRig({ overheadOccluders: [] });
    settle(m, rig, 60);
    const open = m.u.uAmbientUp.value.clone();
    rig.overheadOccluders = over;
    m.lighting.update(rig, m.context, 1 / 60);
    settle(m, rig, 300);
    const under = m.u.uAmbientUp.value.clone();
    assert.ok(luminance(under) < luminance(open) * 0.95, `the sky ambient drops under the gantry (${luminance(open).toFixed(3)} → ${luminance(under).toFixed(3)})`);
    // The bounce part of the down ambient: desaturated key × bounce.
    const expected = m.u.uKeyColor.value.clone().multiplyScalar(LIGHT_TUNING.bounce);
    const grey = luminance(expected);
    expected.setRGB(grey + (expected.r - grey) * LIGHT_TUNING.ambientSaturation, grey + (expected.g - grey) * LIGHT_TUNING.ambientSaturation, grey + (expected.b - grey) * LIGHT_TUNING.ambientSaturation);
    assert.ok(m.u.uBounceDown.value.toArray().every((v, i) => Math.abs(v - expected.toArray()[i]) < 1e-4), 'uBounceDown = the key\'s bounce');
    close(m.u.uShadeChroma.value, LIGHT_TUNING.worldShadeSaturation / LIGHT_TUNING.ambientSaturation, 1e-12, 'shade chroma');
    // Eased: one 60 Hz frame after the edge moves 1 − e^(−1/6) of the way.
    const fresh = mount();
    const edge = dayRig({ overheadOccluders: [] });
    settle(fresh, edge, 60);
    edge.overheadOccluders = over;
    fresh.lighting.update(edge, fresh.context, 1 / 60);
    fresh.lighting.setTuning({ worldShadeSky: 0.3 });
    assert.ok(luminance(fresh.u.uAmbientUp.value) > luminance(under), 'not a snap');
    m.lighting.dispose();
    fresh.lighting.dispose();
});

check('shadeReference: world = 1 and groundLit = 1 give exactly the pre-wave shading; shade (groundLit 0) darkens the bounce and turns bluer', () => {
    const m = mount();
    settle(m, dayRig({ halo: null }), 60);
    const features = m.lighting.shadowFeatures;
    let seed = 21;
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 400; i++) {
        const position = [random() * 0.6 - 0.3, -0.05 - random() * 0.4, -0.2 - random() * 0.6];
        const normal = new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize().toArray();
        const sample = { albedo: [0.3, 0.32, 0.35], normal, position, kind: ['carbon', 'rubber', 'fabric', 'tub'][i % 4] };
        for (const lowPower of [false, true]) {
            const before = shadeReference(m.u, sample, { lowPower });
            const after = shadeReference(m.u, sample, { lowPower, features, world: 1, groundLit: 1 });
            assert.ok(before.every((v, k) => Math.abs(v - after[k]) < 1e-12), `sample ${i}: ${before} vs ${after}`);
        }
    }
    const down = { albedo: [0.5, 0.5, 0.5], normal: [0, -1, 0], position: [0, -0.2, -0.4], kind: 'padding' };
    const lit = shadeReference(m.u, down, { lowPower: true, features, groundLit: 1 });
    const shaded = shadeReference(m.u, down, { lowPower: true, features, groundLit: 0 });
    assert.ok(luminance({ r: shaded[0], g: shaded[1], b: shaded[2] }) < luminance({ r: lit[0], g: lit[1], b: lit[2] }), 'a floor-facing surface loses its bounce over shaded ground');
    const chroma = (c) => Math.max(...c) - Math.min(...c);
    assert.ok(chroma(shaded) / luminance({ r: shaded[0], g: shaded[1], b: shaded[2] }) > chroma(lit) / luminance({ r: lit[0], g: lit[1], b: lit[2] }), 'shade keeps more chroma');
    // The halo on the key in the reference (desktop): the pillar's shadow on the wheel top.
    settle(m, dayRig({ sunDirection: sunDirection(35, 0) }), 60);
    const stripe = { albedo: [0.5, 0.5, 0.5], normal: [0, 1, 0], position: [0, -0.02, -0.25], kind: 'trim' };
    const inStripe = [];
    for (let x = -0.1; x <= 0.1; x += 0.002) {
        const view = new THREE.Vector3(x, -0.02, -0.3).sub(EYE).toArray();
        inStripe.push(luminance(Object.fromEntries(['r', 'g', 'b'].map((c, k) => [c, shadeReference(m.u, { ...stripe, position: view }, { lowPower: false, features })[k]]))));
    }
    assert.ok(Math.min(...inStripe) < 0.8 * Math.max(...inStripe), 'the pillar shades the wheel plane in the reference');
    m.lighting.dispose();
});

// ── S3: the probe's look-ahead guard (CPU twin) ──────────────────────────

/**
 * Drives the probe's CPU twin along a straight path: shade(s) is the rim's
 * lit fraction at path metre s. Returns the cockpit's world value per frame.
 * The twin reads where the car is when the cockpit draws (the GPU takes its
 * points one travel ahead for exactly that). `blind` drops the look-ahead
 * (a moving caster it cannot know): only the raw shade's own dip rate guards.
 */
function simulate({ fps, speed, shade, seconds = 6, flickerSafe = false, blind = false }) {
    const T = SHADE_PROBE_TUNING;
    const dt = 1 / fps;
    const cell = createProbeCell();
    const lens = { guard: 0, eased: 1 };
    const samples = new Float64Array(T.pathIntervals);
    const out = [];
    let restart = true;
    for (let i = 1; i <= Math.round(seconds * fps); i++) {
        const s = speed * i * dt;
        const raw = shutterShade(shade, s, Math.max(speed * dt, speed * T.minShutterSeconds));
        lookAheadSamples(shade, s, Math.max(speed, T.minLookAheadSpeed) * T.lookAheadSeconds, samples);
        const result = stepProbeReference(cell, lens, { raw, dips: blind ? 0 : countDips(samples), dt, restart, flickerSafe });
        restart = false;
        out.push({ t: i * dt, world: result.world, guard: result.guard, raw });
    }
    return out;
}

/**
 * Flashes as opposing swings of the world shade: a fall of more than `depth`
 * from the running peak, then a rise of more than `depth` from the trough, is
 * one; the most in any 1 s window (WCAG 2.3.1's pair of opposing changes).
 */
function swingsPerSecond(series, depth = 0.3) {
    const events = [];
    let low = series[0].world;
    let high = low;
    let direction = 0;
    for (const { t, world } of series) {
        if (direction >= 0) {
            high = Math.max(high, world);
            if (high - world > depth) {
                events.push(t);
                direction = -1;
                low = world;
            }
        }
        if (direction < 0) {
            low = Math.min(low, world);
            if (world - low > depth) {
                events.push(t);
                direction = 1;
                high = world;
            }
        }
    }
    let best = 0;
    for (let i = 0; i < events.length; i++) {
        let n = 0;
        for (let j = i; j < events.length && events[j] - events[i] < 1; j++) n++;
        best = Math.max(best, n);
    }
    return best / 2;
}

/** Most dips of the world value below 1 − depth (from above) in any 1 s. */
function flashesPerSecond(series, depth = 0.3) {
    const starts = [];
    let dark = false;
    for (const { t, world } of series) {
        const now = world < 1 - depth;
        if (now && !dark) starts.push(t);
        dark = now;
    }
    let best = 0;
    for (let i = 0; i < starts.length; i++) {
        let n = 0;
        for (let j = i; j < starts.length && starts[j] - starts[i] < 1; j++) n++;
        best = Math.max(best, n);
    }
    return best;
}

const KMH300 = 300 / 3.6;
const forest = (gap, from = 150) => (s) => (s > from && Math.floor((s - from) / gap) % 2 === 1 ? 0.2 : 1);
const bridge = (at, width = 8) => (s) => (s > at && s < at + width ? 0.15 : 1);

check('look-ahead guard: forests with 12 m and 5 m gaps at 300 km/h flash at most 3 times in any second, at 30, 60 and 144 fps; the guard is up before the first shadow', () => {
    for (const gap of [12, 5]) {
        for (const fps of [30, 60, 144]) {
            const series = simulate({ fps, speed: KMH300, shade: forest(gap) });
            const flashes = flashesPerSecond(series);
            assert.ok(flashes <= 3, `gap ${gap} m @ ${fps} fps: ${flashes} flashes in a second`);
            const first = series.find(({ raw }) => raw < 0.95);
            assert.ok(first && first.guard > 0.9, `gap ${gap} m @ ${fps} fps: the guard is ${first?.guard.toFixed(2)} at the first shadow`);
            console.log(`  gap ${gap} m @ ${fps} fps: ${flashes} flash(es)/s, min world ${Math.min(...series.slice(fps).map((x) => x.world)).toFixed(2)}`);
        }
    }
    // Without the guard the same forest would flash 4+ a second (the reason it exists).
    const unguarded = simulate({ fps: 60, speed: KMH300, shade: forest(12) }).map((x) => ({ t: x.t, world: x.raw }));
    assert.ok(flashesPerSecond(unguarded) >= 4, `the raw shade flashes ${flashesPerSecond(unguarded)} a second`);
});

const posts = (period, width, from = 150) => (s) => (s > from && ((s - from) % period) < width ? 0.15 : 1);
/** 0.3–0.8 m trunks every 6–15 m (seeded), the review's irregular case. */
const trunks = (() => {
    let seed = 7;
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const edges = [];
    for (let x = 150; x < 900;) {
        const width = 0.3 + random() * 0.5;
        edges.push([x, x + width]);
        x += 6 + random() * 9;
    }
    return (s) => (edges.some(([a, b]) => s >= a && s < b) ? 0.15 : 1);
})();

check('thin casters at 30, 60 and 144 fps: no shadow falls between the look-ahead\'s taps, so posts and trunks never swing the world shade by more than 0.3 three times in a second', () => {
    const cases = [];
    for (const kmh of [100, 200, 300]) {
        for (const [period, width] of [[12, 0.6], [6, 1], [4, 0.5], [8, 0.3], [5, 0.4], [3, 1.5]]) cases.push([`posts ${width} m every ${period} m at ${kmh} km/h`, kmh, posts(period, width)]);
    }
    for (const kmh of [200, 250, 300]) cases.push([`trunks at ${kmh} km/h`, kmh, trunks]);
    let worst = 0;
    for (const [name, kmh, shade] of cases) {
        for (const fps of [30, 60, 144]) {
            const series = simulate({ fps, speed: kmh / 3.6, shade, seconds: 8 }).filter((x) => x.t > 1);
            const swings = swingsPerSecond(series, 0.3);
            worst = Math.max(worst, swings);
            assert.ok(swings < 3, `${name} @ ${fps} fps: ${swings} swings deeper than 0.3 in a second`);
        }
    }
    // The review's case (0.6 m every 12 m at 300 km/h): 7 a second at 144 fps before.
    for (const fps of [30, 60, 144]) {
        const series = simulate({ fps, speed: KMH300, shade: posts(12, 0.6) }).filter((x) => x.t > 1);
        assert.equal(swingsPerSecond(series, 0.3), 0, `0.6 m every 12 m @ ${fps} fps`);
    }
    console.log(`  worst: ${worst} swing(s) deeper than 0.3 in a second over ${cases.length * 3} runs`);
});

check('the raw shade\'s own dip rate (the look-ahead blind: a moving caster): thin posts and trunks stay at 3 swings deeper than 0.3 a second or fewer', () => {
    for (const [name, shade] of [['posts 0.6/12', posts(12, 0.6)], ['posts 0.5/4', posts(4, 0.5)], ['posts 1/6', posts(6, 1)], ['posts 0.4/5', posts(5, 0.4)], ['trunks', trunks]]) {
        for (const kmh of [150, 200, 300]) {
            for (const fps of [30, 60, 144]) {
                const series = simulate({ fps, speed: kmh / 3.6, shade, blind: true }).filter((x) => x.t > 1);
                const swings = swingsPerSecond(series, 0.3);
                assert.ok(swings <= 3, `${name} at ${kmh} km/h @ ${fps} fps, blind: ${swings} a second`);
            }
        }
    }
    // Without any guard the same posts swing 5+ a second (what the rate is for).
    const bare = simulate({ fps: 144, speed: KMH300, shade: posts(12, 0.6), blind: true, seconds: 4 }).map((x) => ({ t: x.t, world: x.raw }));
    assert.ok(swingsPerSecond(bare, 0.3) >= 5, `the raw shade swings ${swingsPerSecond(bare, 0.3)} a second`);
});

check('look-ahead guard: a single bridge and two bridges 0.5 s apart stay unguarded and reach full depth', () => {
    for (const fps of [30, 60, 144]) {
        for (const [name, shade] of [['single', bridge(200)], ['double', (s) => Math.min(bridge(200)(s), bridge(200 + 0.5 * KMH300)(s))]]) {
            const series = simulate({ fps, speed: KMH300, shade });
            const guard = Math.max(...series.map((x) => x.guard));
            const deepest = Math.min(...series.map((x) => x.world));
            assert.ok(guard < 0.05, `${name} @ ${fps}: guard ${guard.toFixed(3)}`);
            assert.ok(deepest < 0.3, `${name} @ ${fps}: the shadow passes at full depth (${deepest.toFixed(2)})`);
        }
    }
});

check('flicker-safe holds the guard at 1; the filters agree at 30, 60 and 144 Hz', () => {
    const safe = simulate({ fps: 60, speed: KMH300, shade: bridge(200), flickerSafe: true });
    assert.ok(safe.every((x) => x.guard === 1), 'guard 1 throughout');
    assert.ok(Math.min(...safe.map((x) => x.world)) > 0.5, 'a lone bridge is eased too');
    // EMA and guard easing are exact in dt: the value at matching times agrees.
    const at = (series, t) => series.reduce((best, x) => (Math.abs(x.t - t) < Math.abs(best.t - t) ? x : best));
    const step = (s) => (s > 50 ? 0.2 : 1);
    const runs = [30, 60, 144].map((fps) => simulate({ fps, speed: 10, shade: step, seconds: 8, flickerSafe: true }));
    for (const t of [5.5, 6, 7]) {
        const values = runs.map((series) => at(series, t).world);
        assert.ok(Math.max(...values) - Math.min(...values) < 0.03, `t ${t} s: ${values.map((v) => v.toFixed(3)).join(' / ')}`);
    }
    const guards = [30, 60, 144].map((fps) => simulate({ fps, speed: KMH300, shade: forest(12) }).find((x) => x.guard > 0.5).t);
    assert.ok(Math.max(...guards) - Math.min(...guards) <= 1 / 30 + 1e-9, `the guard engages at the same time (${guards.map((t) => t.toFixed(3)).join(' / ')} s)`);
});

check('a 0.15 m bar at 300 km/h never gives a black frame (the 8-tap shutter over at least 1/60 s), and 144 Hz is no harsher than 60 Hz', () => {
    for (const fps of [30, 60, 144]) {
        const series = simulate({ fps, speed: KMH300, shade: bridge(200, 0.15) });
        const deepest = Math.min(...series.map((x) => x.raw));
        assert.ok(deepest >= 0.85, `${fps} fps: raw ${deepest.toFixed(2)}`);
    }
    for (const [period, width] of [[12, 0.6], [5, 0.4]]) {
        const raw = (fps) => Math.min(...simulate({ fps, speed: KMH300, shade: posts(period, width), seconds: 3 }).map((x) => x.raw));
        assert.ok(raw(144) >= raw(60) - 0.02, `${width} m posts: the raw dip at 144 Hz (${raw(144).toFixed(2)}) is no deeper than at 60 Hz (${raw(60).toFixed(2)})`);
    }
});

// ── Self-reject ──────────────────────────────────────────────────────────

check('self-reject: the car-box exit is within ±5 cm of the true exit over 64 directions × 12 points (inside and outside the box)', () => {
    const { min, max } = CAR_SHADOW_BOX;
    const inside = (p) => p.every((v, k) => v >= min[k] && v <= max[k]);
    let seed = 17;
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    let crossings = 0;
    for (let d = 0; d < 64; d++) {
        const e = 3 + (d % 8) * 11;
        const az = (d * 360) / 64;
        const l = sunDirection(e, az).toArray();
        for (let i = 0; i < 12; i++) {
            const o = i < 8
                ? [min[0] + random() * (max[0] - min[0]), min[1] + random() * (max[1] - min[1]), min[2] + random() * (max[2] - min[2])]
                : [random() * 8 - 4, random() * 1.2, random() * 10 - 5];
            // Brute force: march 1 mm steps to the last point inside.
            let last = 0;
            let entered = inside(o);
            for (let t = 0; t < 12; t += 0.001) {
                const p = [o[0] + l[0] * t, o[1] + l[1] * t, o[2] + l[2] * t];
                if (inside(p)) {
                    last = t;
                    entered = true;
                } else if (entered && t > last + 0.01) {
                    break;
                }
            }
            const exit = carBoxExit(o, l, min, max);
            assert.ok(Math.abs(exit - last) <= 0.05, `dir ${d} point ${i}: ${exit.toFixed(3)} vs ${last.toFixed(3)}`);
            crossings += last > 0 ? 1 : 0;
        }
    }
    assert.ok(crossings > 500, `most rays cross the box (${crossings})`);
});

// ── Step-once and allocation ─────────────────────────────────────────────

/** A renderer stub: counts passes and clears, never touches GL (the probe's CPU side only). */
function stubRenderer() {
    return {
        passes: 0,
        compiled: 0,
        clears: 0,
        target: null,
        extensions: { has: () => true },
        getRenderTarget() { return this.target; },
        setRenderTarget(target) { this.target = target; },
        render() { this.passes++; },
        compile() { this.compiled++; },
        getClearColor(color) { return color.set(0, 0, 0); },
        getClearAlpha() { return 0; },
        setClearColor() {},
        clear() { this.clears++; },
    };
}

function probeContext() {
    const light = new THREE.DirectionalLight(0xffffff, 1);
    light.shadow.map = { texture: new THREE.Texture() };
    light.shadow.camera.updateMatrixWorld();
    const camera = new THREE.PerspectiveCamera();
    camera.updateMatrixWorld();
    return { camera, carBodyMatrix: new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(40, 0, 0), sunDir: new THREE.Vector3(0.3, 0.8, 0.2).normalize(), shadowLights: [light], speed: 60, cut: 0 };
}

function straightTrack(count = 600, spacing = 2) {
    return {
        count,
        spacing,
        xs: Float32Array.from({ length: count }, (_, i) => i * spacing),
        ys: new Float32Array(count),
        zs: new Float32Array(count),
        nx: new Float32Array(count),
        nz: new Float32Array(count).fill(1),
    };
}

check('step-once (D9): render() runs only after a step; a double render, the warm-up compile and a zero-dt frame never advance the filters', () => {
    const renderer = stubRenderer();
    const probe = createShadeProbe({ renderer, track: straightTrack() });
    const ctx = probeContext();
    assert.equal(renderer.clears, 2, 'both state targets start lit');
    assert.equal(renderer.target, null, 'the clears restore the bound target');
    assert.equal(probe.ready, false);
    assert.equal(probe.render(ctx), false, 'no step, no pass');
    probe.step(1 / 60, ctx);
    assert.equal(probe.render(ctx), true);
    assert.equal(renderer.passes, 2, 'samples + state');
    assert.equal(probe.ready, true);
    assert.equal(probe.render(ctx), false, 'the second render of the frame does nothing');
    assert.equal(renderer.passes, 2);
    probe.step(0, ctx);
    assert.equal(probe.render(ctx), false, 'dt 0 (warm-up, photo) never steps');
    assert.equal(probe.compile().length, 2);
    assert.equal(renderer.compiled, 1);
    assert.equal(probe.render(ctx), false, 'compiling does not arm a pass');
    assert.equal(createShadeProbe({ renderer, lowPower: true }), null, 'phones have no probe (S5 taps the sun map)');
    // A restart (a cut, a return from idle): the state it would show is
    // cleared to lit at once, and the cockpit reads the lit texel until the
    // next run has written it.
    const clears = renderer.clears;
    probe.invalidate();
    assert.equal(renderer.clears, clears + 1, 'the current state is cleared');
    assert.equal(probe.ready, false);
    probe.invalidate();
    assert.equal(renderer.clears, clears + 1, 'already lit: no second clear');
    ctx.cut = 7;
    probe.step(1 / 60, ctx);
    assert.equal(probe.render(ctx), true);
    assert.equal(probe.ready, true);
    ctx.cut = 8;
    probe.step(1 / 60, ctx);
    assert.equal(probe.ready, false, 'a cut restarts');
    assert.equal(renderer.clears, clears + 2);
    probe.dispose();
    assert.equal(probe.render(ctx), false);
});

check('one frame ahead: the grid, the ring and the lens are taken where the next frame reads them, over a shutter of at least 1/60 s of travel (144 Hz no harsher than 60 Hz)', () => {
    const renderer = stubRenderer();
    const probe = createShadeProbe({ renderer, track: straightTrack() });
    const [sampleMaterial] = probe.compile();
    const u = sampleMaterial.uniforms;
    const ctx = probeContext();
    // A light box that covers the run, so the look-ahead has its full second.
    Object.assign(ctx.shadowLights[0].shadow.camera, { left: -1000, right: 1000, top: 1000, bottom: -1000 });
    ctx.shadowLights[0].shadow.camera.updateMatrixWorld(true);
    const at = (x) => {
        ctx.carBodyMatrix.makeRotationY(Math.PI / 2).setPosition(x, 0, 0);
        ctx.camera.position.set(x, 0.66, 0);
        ctx.camera.updateMatrixWorld(true);
    };
    const speed = 300 / 3.6;
    ctx.speed = speed;
    at(100);
    probe.step(1 / 144, ctx);
    probe.render(ctx);
    // A restart has no travel: the shutter runs along the car's +Z (world +X here), 1/60 s of it.
    close(u.uShutter.value.x, speed / 60, 1e-6, 'restart shutter along the heading');
    close(u.uShutter.value.length(), speed / 60, 1e-6, 'restart shutter length');
    const cells = Float64Array.from(u.uGrid.value);
    const travel = speed / 144;
    at(100 + travel);
    probe.step(1 / 144, ctx);
    probe.render(ctx);
    for (let k = 0; k < 16; k++) {
        close(u.uGrid.value[k * 3] - cells[k * 3], 2 * travel, 1e-3, `cell ${k}: one travel on, plus the step ahead`);
    }
    close(u.uShutter.value.x, speed / 60, 1e-6, '144 Hz: the shutter spans 1/60 s, not the frame');
    close(u.uLensPoint.value.x, 100 + 2 * travel, 1e-3, 'the lens point one travel ahead');
    close(u.uLensShutter.value.length(), speed / 60, 1e-6, 'the lens shutter too');
    // At 30 Hz the frame's travel is longer than 1/60 s: the shutter is the travel.
    at(100 + travel + speed / 30);
    probe.step(1 / 30, ctx);
    probe.render(ctx);
    close(u.uShutter.value.x, speed / 30, 1e-4, '30 Hz: the shutter is the frame');
    // A trackside (TV) camera stands still: its lens texel takes no shutter, the car's grid still does.
    ctx.carBodyMatrix.setPosition(100 + 2 * travel + speed / 30, 0, 0);
    probe.step(1 / 60, ctx);
    probe.render(ctx);
    assert.equal(u.uLensShutter.value.length(), 0, 'a static camera: no lens shutter');
    close(u.uShutter.value.x, speed / 60, 1e-4, 'the car keeps its 1/60 s');
    // The look-ahead: 65 points bounding 64 intervals over the next second.
    assert.equal(u.uPathCount.value, SHADE_PROBE_TUNING.pathIntervals + 1);
    close(u.uPath.value[3 * SHADE_PROBE_TUNING.pathIntervals] - u.uPath.value[0], speed, 2, 'the path spans a second of travel');
    probe.dispose();
});

check('the cockpit reads the probe only once it has run since its last restart (a lit texel before: the first onboard frame, a return from idle)', () => {
    const m = mount();
    const grid = new THREE.Texture();
    const probe = { grid, lens: grid, flickerSafe: false, ready: false };
    const rig = dayRig({ shadeProbe: probe });
    settle(m, rig, 2);
    const fallback = m.u.uShadeGrid.value;
    assert.ok(fallback && fallback !== grid && fallback.image.width === 1, 'the 1×1 lit fallback');
    assert.deepEqual([...fallback.image.data], [255, 255, 255, 255]);
    probe.ready = true;
    settle(m, rig, 1);
    assert.equal(m.u.uShadeGrid.value, grid, 'ready: the state target');
    probe.ready = false;
    settle(m, rig, 1);
    assert.equal(m.u.uShadeGrid.value, fallback, 'restarted: lit again');
    m.lighting.dispose();
});

/**
 * Counts three.js math objects constructed while `run` executes (their
 * constructors set a type flag; an accessor on the prototype counts it).
 */
function countConstructions(run) {
    const flags = [[THREE.Vector2, 'isVector2'], [THREE.Vector3, 'isVector3'], [THREE.Vector4, 'isVector4'], [THREE.Color, 'isColor'], [THREE.Matrix4, 'isMatrix4']];
    const counts = {};
    const saved = flags.map(([type, flag]) => [type, flag, Object.getOwnPropertyDescriptor(type.prototype, flag)]);
    for (const [type, flag] of flags) {
        Object.defineProperty(type.prototype, flag, { configurable: true, get: () => true, set() { counts[type.name] = (counts[type.name] ?? 0) + 1; } });
    }
    try {
        run();
    } finally {
        for (const [type, flag, descriptor] of saved) {
            Object.defineProperty(type.prototype, flag, descriptor ?? { value: true, writable: true, configurable: true });
        }
    }
    return counts;
}

{
    const self = fileURLToPath(import.meta.url);
    // The lowest of three fresh processes each: one process's JIT choices can
    // box a few more doubles for its whole life (allocation-probe.mjs).
    const clean = probeAllocations(self, 'clean', { atMost: 0, attempts: 3 });
    // The control takes the HIGHEST of up to five processes (stopping at the
    // first that sees the object): the lowest would pick the run whose
    // mid-chunk scavenges under-read the most (11.5 B for a 16 B object once,
    // 02.10; 12.2 B in about one run in three, 09.10, and in all three on a
    // loaded machine, 11.10: test:game:gpu stopped there). The clean path
    // above still takes its lowest of three.
    let leak = 0;
    for (let attempt = 0; attempt < 5 && leak < 20; attempt++) {
        leak = Math.max(leak, probeAllocations(self, 'leak', { attempts: 1 }));
    }
    // What remains is V8 boxing a few doubles (a double stored into a
    // three.js uniform's `value`, or passed to a call TurboFan did not
    // inline), as cockpit-lighting-selftest allows: no object, array or
    // closure per frame.
    check(`per frame (two cockpits with halo, probe, overhead and car light; the car-light scalars; the probe's step and CPU half of render): ${clean.toFixed(0)} B/frame of boxed doubles, no objects; the leak control reads ${leak.toFixed(0)} B`, () => {
        // The clean path's boxing varies by tens of bytes between processes, so
        // the control is absolute: the probe must see the leak's object.
        assert.ok(leak >= 20, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 160, `${clean.toFixed(1)} B per frame`);
        const frame = probeFrame(false);
        for (let i = 0; i < 50; i++) frame(i);
        assert.deepEqual(countConstructions(() => { for (let i = 0; i < 200; i++) frame(i); }), {}, 'no three.js object is constructed per frame');
    });
}

check('V8 element kinds: the probe\'s setCarBox and the cockpit\'s hand proxy never hand a generic descriptor array to three\'s Vector3.fromArray, so every Matrix4 stays PACKED_DOUBLE', () => {
    const self = fileURLToPath(import.meta.url);
    const run = (mode) => {
        const child = spawnSync(process.execPath, ['--allow-natives-syntax', self, ELEMENTS_KIND_FLAG, mode], { encoding: 'utf8' });
        assert.equal(child.status, 0, child.stderr);
        return JSON.parse(child.stdout.trim().split('\n').pop());
    };
    const ours = run('package');
    const control = run('control');
    assert.equal(ours.bounds, 'O', 'the hostile fixture is generic (spread from frozen literals; carDescriptors itself builds packed doubles since F-1)');
    assert.equal(ours.kinds.D, ours.total, `matrices after setCarBox and the cockpit updates: ${JSON.stringify(ours.kinds)}`);
    console.log(`  ${ours.total} matrices stay PACKED_DOUBLE; the control (fromArray on the bounds) leaves ${control.kinds.O} of ${control.total} generic`
        + (control.kinds.O === 0 ? ' (this V8 no longer shows the mechanism)' : ''));
});

/**
 * The child of the element-kind check: three's matrix math reads Matrix4
 * elements through Vector3.fromArray (setFromMatrixColumn) as a frame does,
 * while the probe's setCarBox and the cockpit lighting (with a generic hand
 * proxy) take descriptor arrays; or, as the control, fromArray takes them.
 *
 * @param {'package'|'control'} mode
 */
function elementsKindProbe(mode) {
    const kind = new Function('e', 'return %HasDoubleElements(e) ? "D" : %HasObjectElements(e) ? "O" : "other";');
    // A hostile input: descriptors.bounds and hand proxies spread from frozen literals (generic arrays), as
    // carDescriptors built them before F-1. Reading by component must hold even then.
    const bounds = { min: [...Object.freeze([-0.9, 0, -2.35])], max: [...Object.freeze([0.9, 0.97, 2.8])] };
    const hand = { center: [...Object.freeze([0.224, -0.016, 0.067])], radii: [...Object.freeze([0.047, 0.075, 0.034])] };
    const matrices = Array.from({ length: 32 }, (_, i) => new THREE.Matrix4().makeRotationY(i * 0.1).setPosition(i, 0.5, 2));
    const column = new THREE.Vector3();
    const product = new THREE.Matrix4();
    const probe = createShadeProbe({ renderer: stubRenderer(), track: straightTrack(), carBox: bounds });
    const m = mount();
    m.lighting.setHandShadowProxy(hand);
    const rig = dayRig({ shadeProbe: probe });
    for (let r = 0; r < 20000; r++) {
        const matrix = matrices[r % 32];
        column.setFromMatrixColumn(matrix, r & 3);
        product.multiplyMatrices(matrix, matrices[(r + 1) % 32]);
        if (r % 100 === 0) {
            if (mode === 'control') column.fromArray(bounds.min);
            else probe.setCarBox(bounds);
        }
        if (r % 400 === 0) m.lighting.update(rig, m.context, 1 / 60);
    }
    const kinds = { D: 0, O: 0, other: 0 };
    for (const matrix of [...matrices, product]) kinds[kind(matrix.elements)]++;
    return { kinds, total: matrices.length + 1, bounds: kind(bounds.min) };
}

/**
 * The per-frame path as Game drives it: cockpit lighting on a desktop and a
 * phone tier, the car-light scalars, the probe's step and render (stub GL).
 */
function probeFrame(leak) {
    const desktop = mount();
    const phone = mount({ lowPower: true, shading: { low: true, tier: 'P', visualsV2: true, glsl } });
    const renderer = stubRenderer();
    const probe = createShadeProbe({ renderer, track: straightTrack() });
    const carLight = createCarLightUniforms({ cockpit: desktop.u });
    const sun = new THREE.DirectionalLight();
    sun.shadow.map = { texture: new THREE.Texture() };
    const overhead = [{ x: 0, z: 0, dirX: 1, dirZ: 0, halfAlong: 4, halfAcross: 8 }, { x: 50, z: 0, dirX: 0, dirZ: 1, halfAlong: 4, halfAcross: 8 }];
    const rig = dayRig({ shadeProbe: probe, overheadOccluders: overhead, carLight, cloudK: 0.8, shadowLight: sun });
    const ctx = probeContext();
    const kept = new Array(64).fill(null);
    return (i) => {
        rig.cloudK = 0.7 + (i % 7) * 0.04;
        desktop.lighting.update(rig, desktop.context, 1 / 60);
        phone.lighting.update(rig, phone.context, 1 / 60);
        updateCarLight(carLight, (i & 1) === 0, 0, rig.cloudK, 1);
        ctx.carBodyMatrix.elements[12] = 40 + (i % 100) * 1.4;
        probe.step(1 / 60, ctx);
        probe.render(ctx);
        // About 56 B a call (an array of eight small integers): well clear of the gate's 20 B.
        if (leak) kept[i & 63] = [i, i, i, i, i, i, i, i];
    };
}

// ── GPU ──────────────────────────────────────────────────────────────────

const GPU_MODULE = `
import * as THREE from 'three';
import { record, finish, fail, attach } from '/padok-harness.js';
import { createCockpitLighting, shadeReference } from '/game/cockpitLighting.js';
import { createHaloOccluderSet, haloVisibility } from '/game/haloOccluders.js';
import { COCKPIT_SHADOW_GLSL as glsl, createShadeProbe } from '/game/cockpitShadeProbe.js';
import { createCarLightUniforms, installCarLightPatch, updateCarLight } from '/game/carLightPatch.js';

const sunDirection = (elevation, azimuth) => {
    const e = elevation * Math.PI / 180;
    const a = azimuth * Math.PI / 180;
    return new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e));
};
const EYE = new THREE.Vector3(${EYE.x}, ${EYE.y}, ${EYE.z});
const runnable = (renderer, material) => {
    const program = renderer.properties.get(material).currentProgram;
    return Boolean(program) && program.diagnostics?.runnable !== false;
};
const readFloat = (renderer, target, w, h) => {
    const out = new Float32Array(w * h * 4);
    if (target.texture.type === THREE.HalfFloatType) {
        const half = new Uint16Array(w * h * 4);
        renderer.readRenderTargetPixels(target, 0, 0, w, h, half);
        for (let i = 0; i < half.length; i++) out[i] = THREE.DataUtils.fromHalfFloat(half[i]);
    } else if (target.texture.type === THREE.FloatType) {
        renderer.readRenderTargetPixels(target, 0, 0, w, h, out);
    } else {
        const bytes = new Uint8Array(w * h * 4);
        renderer.readRenderTargetPixels(target, 0, 0, w, h, bytes);
        for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] / 255;
    }
    return out;
};

try {
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false });
    renderer.setPixelRatio(1);
    renderer.setSize(64, 64, false);
    renderer.toneMapping = THREE.NoToneMapping;

    // ── 1. Every new program links and draws ──
    {
        const target = new THREE.WebGLRenderTarget(16, 16, { type: THREE.FloatType });
        const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100);
        camera.position.copy(EYE);
        camera.updateMatrixWorld();
        const quad = new THREE.PlaneGeometry(0.6, 0.6).rotateX(-Math.PI / 2).translate(0, -0.03, -0.3);
        quad.setAttribute('color', new THREE.Float32BufferAttribute(new Array(12).fill(0.5), 3));
        const mesh = new THREE.Mesh(quad);
        mesh.frustumCulled = false;
        const scene = new THREE.Scene();
        scene.add(mesh);
        const sun = new THREE.DirectionalLight(0xffffff, 2);
        sun.castShadow = true;
        sun.position.set(10, 20, 5);
        const caster = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
        caster.castShadow = true;
        const shadowScene = new THREE.Scene();
        shadowScene.add(sun, sun.target, caster);
        renderer.shadowMap.enabled = true;
        renderer.render(shadowScene, camera);
        const probe = createShadeProbe({ renderer, track: null });
        const group = new THREE.Group();
        const rig = { sunDirection: sunDirection(35, 10), sunColor: new THREE.Color(2, 2, 2), hemisphereSky: new THREE.Color(0.4, 0.5, 0.6), hemisphereGround: new THREE.Color(0.1, 0.1, 0.1),
            halo: createHaloOccluderSet(), shadeProbe: probe, shadowLight: sun, cloudK: 0.9 };
        const variants = [[false, false], [false, true], [false, { low: false, tier: 'H', visualsV2: false, glsl }], [false, { low: true, tier: 'L', visualsV2: false, glsl }],
            [false, { low: true, tier: 'R', visualsV2: true, glsl }], [true, { low: true, tier: 'P', visualsV2: true, glsl }], [true, { low: true, tier: 'P', visualsV2: false, glsl }]];
        let linked = 0;
        let total = 0;
        for (const [lowPower, shading] of variants) {
            const lighting = createCockpitLighting({ lowPower });
            lighting.setLowShading(shading);
            const print = new THREE.DataTexture(new Uint8Array([200, 200, 200, 255]), 1, 1);
            print.needsUpdate = true;
            const materials = [lighting.createSurfaceMaterial('carbon', { twill: true }), lighting.createSurfaceMaterial('rubber'),
                lighting.createSurfaceMaterial('fabric', { smear: true }), lighting.createSurfaceMaterial('panel', { map: print, twill: true, mask: true, vertexColors: false }),
                lighting.createSurfaceMaterial('tub', { twill: true, side: THREE.DoubleSide })];
            lighting.update(rig, { camera, group, steeringWheel: null, telemetry: null }, 1 / 60);
            for (const material of materials) {
                mesh.material = material;
                renderer.setRenderTarget(target);
                renderer.render(scene, camera);
                const pixels = new Float32Array(16 * 16 * 4);
                renderer.readRenderTargetPixels(target, 0, 0, 16, 16, pixels);
                total++;
                if (runnable(renderer, material) && pixels.every(Number.isFinite)) linked++;
            }
            lighting.dispose();
        }
        renderer.setRenderTarget(null);
        record('every cockpit program links and draws finite pixels (H, L, P+flag, P, R, boolean; 5 kinds each)', linked === total, linked + ' / ' + total);
        const body = new THREE.Matrix4();
        probe.step(1 / 60, { speed: 30 });
        record('both probe passes run', probe.render({ camera, carBodyMatrix: body, sunDir: sunDirection(50, 20), shadowLights: [sun] }));
        record('the probe passes link', probe.compile().every((material) => runnable(renderer, material)), probe.format);
        probe.dispose();
    }

    // ── 3. The pillar stripe: from the foot over the body into the cockpit ──
    {
        const W = 240;
        const H = 135;
        const target = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType });
        const group = new THREE.Group();
        const plane = -0.005;
        const split = -0.267;
        const bodyGeometry = new THREE.PlaneGeometry(0.5, 0.9).rotateX(-Math.PI / 2).translate(0, plane, split - 0.45);
        const cockpitGeometry = new THREE.PlaneGeometry(0.5, 0.25).rotateX(-Math.PI / 2).translate(0, plane, split + 0.125);
        cockpitGeometry.setAttribute('color', new THREE.Float32BufferAttribute(new Array(12).fill(0.5), 3));
        for (const detail of ['full', 'low']) {
            for (const fovH of [75, 90]) {
                for (const [elevation, azimuth] of [[30, 0], [45, 8]]) {
                    const aspect = 16 / 9;
                    const fovV = 2 * Math.atan(Math.tan((fovH * Math.PI) / 360) / aspect) * 180 / Math.PI;
                    const camera = new THREE.PerspectiveCamera(fovV, aspect, 0.02, 20);
                    camera.position.copy(EYE);
                    camera.rotation.set(-0.3, 0, 0);
                    camera.updateMatrixWorld();
                    const lighting = createCockpitLighting({ lowPower: detail === 'low' });
                    lighting.setLowShading({ low: detail === 'low', tier: detail === 'low' ? 'P' : 'H', visualsV2: true, glsl });
                    lighting.setTuning({ ambientFloor: 0 });
                    const cockpitMaterial = lighting.createSurfaceMaterial('trim');
                    const carLight = createCarLightUniforms({ cockpit: lighting.uniforms });
                    const bodyMaterial = new THREE.MeshStandardMaterial({ color: 0x808080, roughness: 1, metalness: 0 });
                    installCarLightPatch(bodyMaterial, carLight, { lowPower: detail === 'low', halo: true });
                    const l = sunDirection(elevation, azimuth);
                    const rig = { sunDirection: l, sunColor: new THREE.Color(2, 2, 2), hemisphereSky: new THREE.Color(0, 0, 0), hemisphereGround: new THREE.Color(0, 0, 0),
                        environmentIntensity: 0, halo: createHaloOccluderSet({ detail }), carLight };
                    const context = { camera, group, steeringWheel: null, telemetry: null };
                    for (let i = 0; i < 30; i++) lighting.update(rig, context, 1 / 60);
                    updateCarLight(carLight, true, 0, 1, 1);
                    const scene = new THREE.Scene();
                    const light = new THREE.DirectionalLight(0xffffff, 2);
                    light.position.copy(l).multiplyScalar(10);
                    scene.add(light, group);
                    const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
                    const cockpit = new THREE.Mesh(cockpitGeometry, cockpitMaterial);
                    cockpit.renderOrder = 1;
                    body.frustumCulled = cockpit.frustumCulled = false;
                    group.add(body, cockpit);
                    renderer.setRenderTarget(target);
                    renderer.setClearColor(0x000000, 0);
                    renderer.clear();
                    renderer.render(scene, camera);
                    const pixels = new Float32Array(W * H * 4);
                    renderer.readRenderTargetPixels(target, 0, 0, W, H, pixels);
                    renderer.setRenderTarget(null);
                    group.remove(body, cockpit);
                    // Each pixel's plane point; the CPU twin's visibility there.
                    const set = createHaloOccluderSet({ detail });
                    const features = lighting.shadowFeatures;
                    const normal = new THREE.Vector3(0, 1, 0).transformDirection(camera.matrixWorldInverse).toArray();
                    const ray = new THREE.Vector3();
                    const dir = l.toArray();
                    const bodyRows = [];
                    const cockpitRows = [];
                    let mismatch = 0;
                    let tested = 0;
                    const image = new Uint8Array(W * H * 4);
                    for (let y = 0; y < H; y++) {
                        let row = null;
                        for (let x = 0; x < W; x++) {
                            ray.set((x + 0.5) / W * 2 - 1, (y + 0.5) / H * 2 - 1, 0.5).unproject(camera).sub(camera.position).normalize();
                            if (ray.y >= -1e-4) continue;
                            const t = (plane - camera.position.y) / ray.y;
                            const p = camera.position.clone().addScaledVector(ray, t);
                            if (Math.abs(p.x) > 0.24 || p.z < split - 0.88 || p.z > split + 0.24) continue;
                            const i = (y * W + x) * 4;
                            const g = pixels[i + 1];
                            const vis = haloVisibility(p.toArray(), dir, 1, set);
                            const side = p.z < split ? 'body' : 'cockpit';
                            // The cockpit side against the whole CPU shading (its GGX lobes vary across the row).
                            const ref = side === 'cockpit'
                                ? shadeReference(lighting.uniforms, { albedo: [0.5, 0.5, 0.5], normal, position: p.clone().applyMatrix4(camera.matrixWorldInverse).toArray(), kind: 'trim' },
                                    { lowPower: detail === 'low', features })[1]
                                : null;
                            (row ??= { body: [], cockpit: [] })[side].push({ x, g, vis, ref, px: p.x, pz: p.z, i });
                        }
                        if (!row) continue;
                        for (const side of ['body', 'cockpit']) {
                            const samples = row[side];
                            if (samples.length < 6) continue;
                            const litLevel = Math.max(...samples.map((s) => s.g));
                            for (const s of samples) {
                                // GPU against the twin away from the penumbrae: the body's diffuse
                                // relative to the row's lit level; the cockpit against shadeReference.
                                if (s.vis > 0.02 && s.vis < 0.98) continue;
                                tested++;
                                const off = side === 'body' ? Math.abs(s.g / litLevel - s.vis) > 0.25 : Math.abs(s.g - s.ref) > 0.03 * Math.max(s.ref, 0.05);
                                if (off) mismatch++;
                            }
                            const dark = samples.filter((s) => s.g < 0.6 * litLevel);
                            // Evidence: each side scaled to its own lit level; the body warm, the cockpit cool.
                            for (const s of samples) {
                                const v = Math.min(1, s.g / Math.max(litLevel, 1e-6));
                                image[s.i] = 255 * v * (side === 'body' ? 1 : 0.75);
                                image[s.i + 1] = 255 * v * 0.85;
                                image[s.i + 2] = 255 * v * (side === 'body' ? 0.7 : 1);
                                image[s.i + 3] = 255;
                            }
                            (side === 'body' ? bodyRows : cockpitRows).push({ y, pz: samples[0].pz, dark: dark.length, expected: samples.filter((s) => s.vis < 0.5).length });
                        }
                    }
                    const label = detail + ' set, FOV ' + fovH + ', sun ' + elevation + '°/' + azimuth + '°';
                    // The stripe: rows where the twin expects shade must show it, on both sides of the edge.
                    const expectedRows = [...bodyRows, ...cockpitRows].filter((r) => r.expected > 0);
                    const gaps = expectedRows.filter((r) => r.dark === 0);
                    const bodyStripe = bodyRows.filter((r) => r.expected > 0 && r.dark > 0).length;
                    const cockpitStripe = cockpitRows.filter((r) => r.expected > 0 && r.dark > 0).length;
                    record('pillar stripe unbroken from the foot into the cockpit: ' + label,
                        gaps.length === 0 && bodyStripe >= 3 && cockpitStripe >= 3 && tested > 200 && mismatch / tested < 0.02,
                        'rows body ' + bodyStripe + ', cockpit ' + cockpitStripe + ', gaps ' + gaps.length + ', GPU≠twin ' + mismatch + '/' + tested);
                    if (elevation === 30) attach('stripe-' + detail + '-fov' + fovH + '.' + W + '.rgba', image);
                    lighting.dispose();
                }
            }
        }
    }

    // ── 4. The shade probe on a real shadow map ──
    {
        const count = 800;
        const spacing = 2;
        const track = { count, spacing, xs: Float32Array.from({ length: count }, (_, i) => i * spacing), ys: new Float32Array(count), zs: new Float32Array(count),
            nx: new Float32Array(count), nz: new Float32Array(count).fill(1) };
        const sunDir = new THREE.Vector3(0.15, 1, 0.25).normalize();
        const makeWorld = (half, mapSize) => {
            const scene = new THREE.Scene();
            const sun = new THREE.DirectionalLight(0xffffff, 1);
            sun.castShadow = true;
            sun.shadow.mapSize.set(mapSize, mapSize);
            Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 900 });
            sun.shadow.camera.updateProjectionMatrix();
            sun.shadow.bias = -0.0002;
            scene.add(sun, sun.target);
            const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 400).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial());
            ground.receiveShadow = true;
            scene.add(ground);
            const add = (x, width, y, height, depth = 40) => {
                const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), new THREE.MeshStandardMaterial());
                mesh.position.set(x + width / 2, y + height / 2, 0);
                mesh.castShadow = true;
                scene.add(mesh);
                return mesh;
            };
            return { scene, sun, add };
        };
        const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
        const carBody = new THREE.Matrix4();
        const follow = (world, x) => {
            // The sun box follows the car (Game #followSun), the shadow map renders with the frame.
            world.sun.target.position.set(x, 0, 0);
            world.sun.position.set(x + sunDir.x * 400, sunDir.y * 400, sunDir.z * 400);
            carBody.makeRotationY(Math.PI / 2).setPosition(x, 0, 0);
            camera.position.set(x, 0.66, 0.03);
            camera.lookAt(x + 10, 0.5, 0);
            camera.updateMatrixWorld();
            renderer.setRenderTarget(null);
            renderer.render(world.scene, camera);
        };
        // The state target: 4×5, the lens texel (0, 0), the ground (1, 0), the grid in rows 1–4.
        const smooth = (a, b, x) => {
            const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
            return t * t * (3 - 2 * t);
        };
        const readProbe = (probe) => {
            const g = readFloat(renderer, probe.targets.state, 4, 5);
            let sumA = 0;
            let sumR = 0;
            let minA = 1;
            let world = 0;
            for (let i = 4; i < 20; i++) {
                const [r, rate, , a] = [g[i * 4], g[i * 4 + 1] * ${SHADE_PROBE_TUNING.rateScale}, g[i * 4 + 2], g[i * 4 + 3]];
                sumA += a;
                sumR += r;
                minA = Math.min(minA, a);
                // The cockpit's cockpitShadeWorld per cell, averaged over the grid.
                const guard = Math.max(g[0], smooth(${SHADE_PROBE_TUNING.rateGuardFrom}, ${SHADE_PROBE_TUNING.rateGuardTo}, rate));
                world += (a + (r - a) * guard) / 16;
            }
            return { a: sumA / 16, r: sumR / 16, minA, world, ground: g[4], guard: g[0], lensEased: g[1], lensRaw: g[2], lensA: g[3], grid: g };
        };
        const swingsPerSecond = (series, depth) => {
            const events = [];
            let low = series[0].world;
            let high = low;
            let direction = 0;
            for (const { t, world } of series) {
                if (direction >= 0) {
                    high = Math.max(high, world);
                    if (high - world > depth) {
                        events.push(t);
                        direction = -1;
                        low = world;
                    }
                }
                if (direction < 0) {
                    low = Math.min(low, world);
                    if (world - low > depth) {
                        events.push(t);
                        direction = 1;
                        high = world;
                    }
                }
            }
            let best = 0;
            for (let i = 0; i < events.length; i++) {
                let n = 0;
                for (let j = i; j < events.length && events[j] - events[i] < 1; j++) n++;
                best = Math.max(best, n);
            }
            return best / 2;
        };
        const drive = (world, probe, { from, speed, frames, fps = 60 }) => {
            const out = [];
            for (let i = 0; i < frames; i++) {
                const x = from + speed * i / fps;
                follow(world, x);
                probe.step(1 / fps, { speed });
                probe.render({ camera, carBodyMatrix: carBody, sunDir, shadowLight: world.sun });
                out.push({ x, ...readProbe(probe) });
            }
            return out;
        };

        // Enclosing caster: the car's own box, riding with the car. Its front
        // faces go into the map (three draws back faces by default, which would
        // leave points inside lit even without the self-reject), and a plate
        // inside it stands in for the airbox or the halo over the cockpit.
        {
            const world = makeWorld(30, 1024);
            const own = world.add(-0.9, 1.8, 0, 0.97, 5.15);
            own.material.shadowSide = THREE.FrontSide;
            const plate = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.03, 0.8), new THREE.MeshStandardMaterial());
            plate.castShadow = true;
            world.scene.add(plate);
            const probe = createShadeProbe({ renderer, track });
            const out = [];
            for (let i = 0; i < 20; i++) {
                const x = 60 + i * 0.5;
                // Body z (forward) is world +x here: the body box spans z −2.35..2.8.
                own.position.set(x + 0.225, 0.485, 0);
                own.rotation.y = Math.PI / 2;
                plate.position.set(x + 0.35, 0.85, 0);
                follow(world, x);
                probe.step(1 / 60, { speed: 30 });
                probe.render({ camera, carBodyMatrix: carBody, sunDir, shadowLight: world.sun });
                out.push(readProbe(probe));
            }
            const last = out[out.length - 1];
            record('an enclosing caster (the car\\'s own) does not darken the grid, the ring or the lens', last.minA > 0.99 && last.r > 0.99 && last.ground > 0.99 && last.lensRaw > 0.99,
                'min A ' + last.minA.toFixed(3) + ', ground ' + last.ground.toFixed(3) + ', lens ' + last.lensRaw.toFixed(3));
            probe.dispose();
        }
        // A bridge overhead darkens; a double render does not step; the lens under it.
        {
            const world = makeWorld(30, 1024);
            world.add(100, 8, 6, 1);
            const probe = createShadeProbe({ renderer, track });
            const out = drive(world, probe, { from: 90, speed: 3, frames: 200 });
            const under = out.reduce((best, s) => (s.a < best.a ? s : best));
            record('a bridge 6 m up shades the cockpit grid and the lens', under.a < 0.1 && under.lensRaw < 0.1, 'A ' + under.a.toFixed(3) + ' at x ' + under.x.toFixed(1) + ', lens ' + under.lensRaw.toFixed(3));
            record('the ground ring sees the bridge', Math.min(...out.map((s) => s.ground)) < 0.6, Math.min(...out.map((s) => s.ground)).toFixed(3));
            const before = readProbe(probe);
            follow(world, out[out.length - 1].x);
            const ran = probe.render({ camera, carBodyMatrix: carBody, sunDir, shadowLight: world.sun });
            const after = readProbe(probe);
            record('a render without a step does not advance the probe', !ran && before.grid.every((v, i) => v === after.grid[i]));
            probe.dispose();
            // D6: the sun's shadow.intensity lifts the probe's shade as three lifts the road's.
            world.sun.shadow.intensity = 0.4;
            const soft = createShadeProbe({ renderer, track });
            const softOut = drive(world, soft, { from: 90, speed: 3, frames: 200 });
            // Frame by frame against the full-strength run over the same path.
            let errorA = 0;
            let errorLens = 0;
            for (let i = 0; i < out.length; i++) {
                errorA = Math.max(errorA, Math.abs(softOut[i].a - (1 - 0.4 * (1 - out[i].a))));
                errorLens = Math.max(errorLens, Math.abs(softOut[i].lensRaw - (1 - 0.4 * (1 - out[i].lensRaw))));
            }
            const softUnder = softOut.reduce((best, s) => (s.a < best.a ? s : best));
            record('shadow.intensity 0.4 lifts the bridge shade on the grid and the lens to 1 - 0.4 x (1 - full), frame by frame',
                errorA < 0.03 && errorLens < 0.03 && Math.abs(softUnder.a - 0.6) < 0.03,
                'under the bridge A ' + softUnder.a.toFixed(3) + ' (expected 0.600); worst frame error A ' + errorA.toFixed(3) + ', lens ' + errorLens.toFixed(3));
            soft.dispose();
            world.sun.shadow.intensity = 1;
        }
        // A 0.15 m bar at 300 km/h never blacks a frame; at walking pace it shades.
        {
            const world = makeWorld(30, 1024);
            world.add(150, 0.15, 4, 0.15);
            for (const [speed, fps] of [[300 / 3.6, 60], [300 / 3.6, 30], [300 / 3.6, 144]]) {
                const probe = createShadeProbe({ renderer, track });
                const out = drive(world, probe, { from: 140, speed, frames: Math.round(0.3 * fps), fps });
                const deepest = Math.min(...out.map((s) => s.minA));
                record('a 0.15 m bar at 300 km/h, ' + fps + ' fps: no black frame', deepest > 0.45, 'min A ' + deepest.toFixed(3));
                probe.dispose();
            }
            const slow = createShadeProbe({ renderer, track });
            const crawl = drive(world, slow, { from: 148, speed: 1, frames: 240 });
            record('the same bar at walking pace does shade (it is in the map)', Math.min(...crawl.map((s) => s.minA)) < 0.35, Math.min(...crawl.map((s) => s.minA)).toFixed(3));
            slow.dispose();
        }
        // The forest: 12 m of canopy, 12 m gaps, at 300 km/h: the guard is up first, ≤ 3 flashes a second.
        {
            const world = makeWorld(150, 2048);
            for (let x = 300; x < 700; x += 24) world.add(x, 12, 8, 4);
            const probe = createShadeProbe({ renderer, track });
            const fps = 60;
            const speed = 300 / 3.6;
            const out = drive(world, probe, { from: 150, speed, frames: 4 * fps, fps });
            const world0 = out.map((s, i) => ({ t: i / fps, world: s.world, raw: s.a, guard: s.guard }));
            const starts = [];
            let dark = false;
            for (const s of world0) {
                const now = s.world < 0.7;
                if (now && !dark) starts.push(s.t);
                dark = now;
            }
            let best = 0;
            for (let i = 0; i < starts.length; i++) {
                let n = 0;
                for (let j = i; j < starts.length && starts[j] - starts[i] < 1; j++) n++;
                best = Math.max(best, n);
            }
            const first = world0.find((s) => s.raw < 0.9);
            const rawStarts = [];
            let rawDark = false;
            for (const s of world0) {
                if (s.raw < 0.7 && !rawDark) rawStarts.push(s.t);
                rawDark = s.raw < 0.7;
            }
            record('forest at 300 km/h on the GPU: guard up before the first shadow, ≤ 3 flashes in any second', first && first.guard > 0.9 && best <= 3 && rawStarts.length >= 6,
                'guard ' + (first?.guard ?? -1).toFixed(2) + ' at the first shadow, ' + best + ' flash(es)/s, raw dips ' + rawStarts.length);
            probe.dispose();
        }
        // Thin posts: 0.6 m every 12 m at 300 km/h, 144 fps (the review's case:
        // 7 flashes a second deeper than 0.3 before the dense look-ahead).
        {
            const world = makeWorld(150, 2048);
            for (let x = 300; x < 700; x += 12) world.add(x, 0.6, 8, 0.6);
            const probe = createShadeProbe({ renderer, track });
            const fps = 144;
            const speed = 300 / 3.6;
            const out = drive(world, probe, { from: 260, speed, frames: Math.round(2.5 * fps), fps });
            const series = out.map((s, i) => ({ t: i / fps, world: s.world }));
            const tail = series.filter((s) => s.t > 1);
            const swings = swingsPerSecond(tail, 0.3);
            const rawDips = (() => {
                let n = 0;
                let lit = true;
                for (const s of out) {
                    if (lit && s.a < 0.8) n++;
                    lit = s.a > 0.9;
                }
                return n;
            })();
            record('thin posts (0.6 m every 12 m) at 300 km/h, 144 fps on the GPU: fewer than 3 swings deeper than 0.3 in any second, the guard up',
                swings < 3 && Math.max(...out.map((s) => s.guard)) > 0.9 && rawDips >= 6,
                swings + ' swing(s)/s, world ' + Math.min(...tail.map((s) => s.world)).toFixed(2) + '..' + Math.max(...tail.map((s) => s.world)).toFixed(2)
                    + ', raw A down to ' + Math.min(...out.map((s) => s.a)).toFixed(2) + ' (' + rawDips + ' dips)');
            probe.dispose();
        }
        // The first onboard frame: a probe created and compiled (the warm-up)
        // but never run reads lit, as does one restarted after a run.
        {
            const fresh = createShadeProbe({ renderer, track });
            fresh.compile();
            const lit = (g) => g.every((v) => Math.abs(v - 1) < 1e-3);
            const before = readFloat(renderer, fresh.targets.state, 4, 5);
            const world = makeWorld(30, 1024);
            world.add(100, 8, 6, 1);
            drive(world, fresh, { from: 101, speed: 3, frames: 5 });
            const shaded = readProbe(fresh);
            fresh.invalidate();
            const after = readFloat(renderer, fresh.targets.state, 4, 5);
            record('a never-run probe (after the warm-up compile) and a restarted one read lit; ready only after a run',
                lit(before) && shaded.a < 0.2 && lit(after) && fresh.ready === false,
                'never run ' + lit(before) + ', under the bridge A ' + shaded.a.toFixed(3) + ', restarted ' + lit(after));
            // The cockpit draws the same with that probe as with none (the white fallback).
            const target = new THREE.WebGLRenderTarget(16, 16, { type: THREE.FloatType });
            const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100);
            camera.position.copy(EYE);
            camera.updateMatrixWorld();
            const quad = new THREE.PlaneGeometry(0.6, 0.6).rotateX(-Math.PI / 2).translate(0, -0.03, -0.3);
            quad.setAttribute('color', new THREE.Float32BufferAttribute(new Array(12).fill(0.5), 3));
            const mesh = new THREE.Mesh(quad);
            mesh.frustumCulled = false;
            const scene = new THREE.Scene();
            scene.add(mesh);
            const group = new THREE.Group();
            const shoot = (shadeProbe) => {
                const lighting = createCockpitLighting({ lowPower: false });
                lighting.setLowShading({ low: false, tier: 'H', visualsV2: false, glsl });
                const material = lighting.createSurfaceMaterial('rubber');
                const rig = { sunDirection: sunDirection(35, 10), sunColor: new THREE.Color(3, 3, 3), hemisphereSky: new THREE.Color(0.4, 0.5, 0.6),
                    hemisphereGround: new THREE.Color(0.1, 0.1, 0.1), halo: null, shadeProbe, cloudK: 1 };
                lighting.update(rig, { camera, group, steeringWheel: null, telemetry: null }, 1 / 60);
                mesh.material = material;
                renderer.setRenderTarget(target);
                renderer.render(scene, camera);
                const px = new Float32Array(16 * 16 * 4);
                renderer.readRenderTargetPixels(target, 0, 0, 16, 16, px);
                renderer.setRenderTarget(null);
                let sum = 0;
                for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2];
                lighting.dispose();
                return sum / (16 * 16 * 3);
            };
            const none = shoot(null);
            const restarted = shoot(fresh);
            const unrun = createShadeProbe({ renderer, track });
            unrun.compile();
            const neverRun = shoot(unrun);
            record('the first onboard frame: the cockpit with a never-run or a restarted probe draws as with none',
                Math.abs(neverRun - none) < 1e-4 && Math.abs(restarted - none) < 1e-4,
                'mean ' + none.toFixed(4) + ' / never run ' + neverRun.toFixed(4) + ' / restarted ' + restarted.toFixed(4));
            unrun.dispose();
            fresh.dispose();
        }
    }
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({ name: 'cockpit shadows', module: GPU_MODULE, minChecks: 24, timeoutMs: 1_200_000 });
if (EVIDENCE && gpu.attachments) {
    mkdirSync(EVIDENCE, { recursive: true });
    for (const [name, bytes] of Object.entries(gpu.attachments)) {
        if (!name.endsWith('.rgba')) continue;
        const flipped = new Uint8Array(bytes.length);
        const W = Number(name.split('.')[1]);
        const H = bytes.length / 4 / W;
        for (let y = 0; y < H; y++) flipped.set(bytes.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
        const file = join(EVIDENCE, `${name.split('.')[0]}.png`);
        writeFileSync(file, encodePng(W, H, flipped));
        console.log(`  evidence: ${file}`);
    }
}

console.log(`\nCockpit shadows: ${checks} checks passed${gpu.skipped ? '' : ` + ${gpu.passed} GPU checks (SwiftShader)`}.`);
