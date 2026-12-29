/**
 * The own car, „Падок P26", as the game assembles it (car wave 4, LOADER;
 * plan §2.3–2.4, W4-3..W4-8, W4-16; errata E1, E2, E10, E21, E26–E28): on the
 * shipped template, desktop and phone:
 *
 * - every LOD level's meshes, materials and draws (LOD0 13 with the helmet,
 *   max 14; LOD1 6; LOD2 1), one material set per car, the onboard parts
 *   (halo, pillar, the hidden cockpit_bead / headrest / controls);
 * - one program per tier for every car (palettes and inks are uniforms);
 * - the corner patch: uCornerMatrix moves parts 4..7 with their wheel
 *   (steer · camber · body⁻¹), identity at rest, allocation-free per frame;
 * - the halo ghost, the hologram, the blur discs, cockpitPosition;
 * - the helmet: one draw, zones by angle (prow shell, dark recessed visor
 *   #1A1F2B, a thin rim in the visor ink, tcam chin), the crown crest (34° →
 *   150°, constant width, square ends, proud) and no crown disc;
 * - a rival's number canvas: the islands, the measured slot under each
 *   island, the ink channel per island (the higher-contrast ink, >= 4.5:1
 *   against its slot for all five rivals, spec §4.5), flipY false,
 *   NoColorSpace, Exo 2 when it loads, disposed with the paint; its glyph
 *   sizes (NUMBER_CAP_SHARE) against Padok's glyphs in the shipped atlas;
 * - tier R: shallow clones with decoded colours × AO, cached, stock material;
 *   the LOD0 lenses (paint since car wave 5, W5-4) keep wave 4's colours;
 * - no 'car-lights' material or program: the LOD0 `lights` mesh draws with
 *   the paint (part 8), receives no shadow.
 * --gpu: every car program (desktop, phone, R) compiles and links in
 * headless Chromium / SwiftShader, and so do the programs the game ships,
 * built by car.js under a PMREM environment with carEffects' dirt, the wear
 * patches and the car-light patch (USE_ENVMAP: the AO patch's specular
 * occlusion); the player at LOD0 shows its engine-cover wordmark through the
 * baked UVs, the phone player at LOD1 its lockup through the LOD1 island
 * (step 7 W2.5), a rival at LOD0 its canvas number and its driver code in the
 * light ink, at LOD1 / LOD2 its body, the LOD1 and LOD0 lenses glow by light
 * id (LOD0: dark when the car's uLightColour is 0, W5-4), the
 * ghost and the helmet render; the GLSL paint decode matches the CPU decode
 * (tier R) pixel for pixel on every palette, phone and desktop, with a
 * mismatched-palette control.
 *
 *   node scripts/game/own-car-selftest.mjs [--no-gpu|--gpu]
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as THREE from 'three';
import {
    CORNER_PATCH,
    HALO_GHOST_OPACITY,
    HALO_GHOST_PATCH,
    NUMBER_CAP_SHARE,
    PAINT_PATCH,
    PAINT_WET_PATCH,
    TYRE_PATCH,
    applyCornerPatch,
    buildBlurDiscs,
    buildCarParts,
    buildHelmet,
    carMaterialState,
    cockpitPosition,
    createCarMaterials,
    createNumberTexture,
    createRescueMaterial,
    makeHaloGhostMaterial,
    makeHologramMaterial,
    rescueGeometry,
    setCarWet,
    updateCornerMatrices,
} from '../../resources/js/game/carModel.js';
import { inksOf, lightColours } from '../../resources/js/game/carPaint.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { CAR_GLB_URL, loadShippedCarTemplate } from './lib/car-template.mjs';
import { runGpuHarness } from './lib/gpu-harness.mjs';

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(await probeCornerFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

/** Draws per level (spec 3.5 + E2: LOD0 13 of 14 with the helmet; LOD1 5 + helmet, W4-5; LOD2 1). */
const DRAWS = Object.freeze({ 0: 13, 1: 6, 2: 1 });
const LOD0_DRAW_LIMIT = 14;
/** Corner (part 4..7) vertices follow their wheel to this precision (m). */
const CORNER_TOLERANCE = 1e-5;

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const template = await loadShippedCarTemplate();
const padok = template.padok;
const regions = padok.regions;
const linear = (hex) => new THREE.Color(hex);
const sameColour = (r, g, b, colour, tolerance = 1e-5) => Math.abs(r - colour.r) < tolerance && Math.abs(g - colour.g) < tolerance && Math.abs(b - colour.b) < tolerance;

// ── LOD levels, materials, draws ─────────────────────────────────────────

for (const lowPower of [false, true]) {
    const label = lowPower ? 'phone' : 'desktop';
    const materials = createCarMaterials(template, { paletteKey: 'padok', lowPower, marks: true, numberTexture: template.atlas });
    const levels = [0, 1, 2].map((level) => buildCarParts(template, { level, lowPower, materials }));
    check(`${label}: LOD0 / 1 / 2 meshes on the shared geometry, one material set, draws ${Object.values(DRAWS).join(' / ')} with the helmet`, () => {
        const [l0, l1, l2] = levels;
        assert.deepEqual(l0.body.children.map((mesh) => mesh.name).sort(), ['car-body', 'car-cockpit-bead', 'car-controls', 'car-halo', 'car-halo-pillar', 'car-headrest', 'car-lights', 'car-mirror-glass']);
        assert.deepEqual(Object.keys(l0.tyres).sort(), ['fl', 'fr', 'rl', 'rr']);
        assert.deepEqual(l1.body.children.map((mesh) => mesh.name), ['car-body-lod1']);
        assert.deepEqual(Object.keys(l1.tyres).sort(), ['fl', 'fr', 'rl', 'rr']);
        assert.deepEqual(l2.body.children.map((mesh) => mesh.name), ['car-body-lod2']);
        assert.equal(l2.tyres, null, 'LOD2 bakes its wheels into the body');
        const helmet = 1;
        assert.equal(l0.body.children.length + 4 + helmet, DRAWS[0]);
        assert.ok(DRAWS[0] <= LOD0_DRAW_LIMIT);
        assert.equal(l1.body.children.length + 4 + helmet, DRAWS[1]);
        assert.equal(l2.body.children.length, DRAWS[2], 'LOD2 has no helmet (W4-5)');
        for (const { body, tyres } of levels) {
            for (const mesh of [...body.children, ...Object.values(tyres ?? {})]) {
                assert.ok(materials.all.includes(mesh.material), `${mesh.name}: from the car's set`);
                assert.equal(mesh.geometry.userData.shared, true, `${mesh.name}: shared geometry`);
                assert.equal(mesh.castShadow, false, `${mesh.name}: the proxy casts`);
                assert.equal(mesh.material.side, THREE.FrontSide);
            }
        }
        const byName = Object.fromEntries(l0.body.children.map((mesh) => [mesh.name, mesh]));
        for (const name of ['car-body', 'car-halo', 'car-halo-pillar', 'car-controls']) {
            assert.equal(byName[name].material, materials.paint, name);
        }
        assert.equal(byName['car-cockpit-bead'].material, materials.trim);
        assert.equal(byName['car-headrest'].material, materials.trim);
        assert.equal(byName['car-mirror-glass'].material, materials.glass);
        // W5-4: the LOD0 lenses draw with the car's paint (part 8, like the LOD1 lens faces); no shadow on a lamp.
        assert.equal(byName['car-lights'].material, materials.paint);
        assert.equal(byName['car-lights'].receiveShadow, false);
        assert.equal(byName['car-lights'].userData.padokKind, 'paint');
        assert.equal(byName['car-body'].receiveShadow, true);
        assert.equal(l0.tyres.fl.material, materials.tyreFront);
        assert.equal(l0.tyres.rr.material, materials.tyreRear);
        assert.equal(l1.tyres.fr.material, materials.tyreFront);
    });
    check(`${label}: the onboard parts: halo, pillar, and the hidden set cockpit_bead / headrest / controls (E2)`, () => {
        const { parts } = levels[0];
        assert.equal(parts.halo.name, 'car-halo');
        assert.equal(parts.haloPillar.name, 'car-halo-pillar');
        assert.deepEqual(parts.onboardHidden.map((mesh) => mesh.userData.padokNode), padok.nodes.onboardHidden);
        assert.deepEqual(padok.nodes.onboardHidden, ['cockpit_bead', 'headrest', 'controls']);
        assert.equal(levels[1].parts, null);
    });
    check(`${label}: patches: paint [paint-wet, padok-paint], tyres [padok-tyre]; stock trim and glass; no lights material (W5-4)`, () => {
        assert.deepEqual(materials.paint.userData.patches.map((patch) => patch.name), [PAINT_WET_PATCH, PAINT_PATCH]);
        assert.deepEqual(materials.tyreFront.userData.patches.map((patch) => patch.name), [TYRE_PATCH]);
        assert.deepEqual(materials.tyreRear.userData.patches.map((patch) => patch.name), [TYRE_PATCH]);
        assert.notEqual(materials.tyreFront, materials.tyreRear, 'separate axles: the tyre-wear patch goes on the front');
        assert.equal(materials.lights, undefined);
        assert.deepEqual(materials.all, [materials.paint, materials.tyreFront, materials.tyreRear, materials.trim, materials.glass]);
        assert.equal(materials.paint.clearcoat, lowPower ? 0 : 1);
        assert.deepEqual(materials.paints, [materials.paint]);
        assert.deepEqual(materials.wheels, [materials.tyreFront, materials.tyreRear]);
    });
    for (const material of materials.all) {
        material.dispose();
    }
}

check('every car of a tier shares one paint and one tyre program: Padok with marks and the five rivals', () => {
    const keys = new Set();
    const tyreKeys = new Set();
    const sets = [];
    for (const paletteKey of [regions.padok ?? 'padok', ...regions.rivals]) {
        const set = createCarMaterials(template, { paletteKey, marks: paletteKey === 'padok', numberTexture: null });
        applyCornerPatch(set.paint);
        keys.add(set.paint.customProgramCacheKey());
        tyreKeys.add(set.tyreFront.customProgramCacheKey());
        sets.push(set);
    }
    assert.equal(keys.size, 1);
    assert.equal(tyreKeys.size, 1);
    const phone = createCarMaterials(template, { lowPower: true });
    applyCornerPatch(phone.paint);
    assert.notEqual(phone.paint.customProgramCacheKey(), [...keys][0], 'phones compile their own (fixed-width SDF) variant');
    for (const set of [...sets, phone]) {
        for (const material of set.all) {
            material.dispose();
        }
    }
});

// ── Corners ──────────────────────────────────────────────────────────────

/**
 * A rig-shaped pivot set (plan §2.5): root → unsprung (identity) → steer at the hub → camber; root → body.
 *
 * @returns {{root: THREE.Group, body: THREE.Group, wheels: Array<{key: string, axle: string, side: number, steer: THREE.Group, camber: THREE.Group}>}}
 */
function pivots() {
    const root = new THREE.Group();
    const unsprung = new THREE.Group();
    const body = new THREE.Group();
    root.add(unsprung, body);
    const wheels = Object.values(template.wheels).map((wheel) => {
        const steer = new THREE.Group();
        steer.name = `wheel-${wheel.key}`;
        steer.position.set(wheel.hub[0], wheel.hub[1], wheel.hub[2]);
        const camber = new THREE.Group();
        steer.add(camber);
        unsprung.add(steer);
        return { key: wheel.key, axle: wheel.axle, side: wheel.side, steer, camber };
    });
    return { root, body, wheels };
}

check('parts 4..7 are the four uprights, each beside its own wheel (fl +X front … rr −X rear)', () => {
    const body = template.geometries.lod0.body;
    const position = body.getAttribute('position');
    const data = body.getAttribute('aPadok');
    const sums = new Map();
    for (let v = 0; v < data.count; v++) {
        const part = Math.round(data.getComponent(v, 2) * 8);
        if (part < 4 || part > 7) {
            continue;
        }
        const sum = sums.get(part) ?? [0, 0, 0, 0];
        sum[0] += position.getX(v);
        sum[1] += position.getY(v);
        sum[2] += position.getZ(v);
        sum[3]++;
        sums.set(part, sum);
    }
    for (const [key, part] of Object.entries(padok.uprights.partIds)) {
        const sum = sums.get(part);
        assert.ok(sum && sum[3] > 50, `part ${part}: ${sum?.[3]} vertices`);
        const hub = template.wheels[key].hub;
        const distance = Math.hypot(sum[0] / sum[3] - hub[0], sum[1] / sum[3] - hub[1], sum[2] / sum[3] - hub[2]);
        assert.ok(distance < 0.35, `${key}: upright centroid ${distance.toFixed(3)} m from its hub`);
    }
});

check('uCornerMatrix: identity at rest; steered, cambered and heaved, every upright vertex follows its wheel (position and normal)', () => {
    const paint = createCarMaterials(template).paint;
    const corner = applyCornerPatch(paint);
    assert.equal(applyCornerPatch(paint), corner, 'one patch per paint');
    assert.ok(paint.userData.patches.some((patch) => patch.name === CORNER_PATCH));
    const rig = pivots();
    updateCornerMatrices(corner, rig.body, rig.wheels);
    for (const matrix of corner.uCornerMatrix.value) {
        matrix.elements.forEach((value, i) => assert.ok(Math.abs(value - (i % 5 === 0 ? 1 : 0)) < 1e-12, 'identity at rest'));
    }
    rig.body.position.set(0.01, -0.02, 0.005);
    rig.body.rotation.set(0.01, 0.002, -0.015);
    for (const wheel of rig.wheels) {
        wheel.steer.rotation.y = wheel.axle === 'front' ? 0.3 : 0;
        wheel.steer.position.y += 0.012;
        wheel.camber.rotation.z = wheel.side * (wheel.axle === 'front' ? 2.5 : 1.5) * (Math.PI / 180);
    }
    updateCornerMatrices(corner, rig.body, rig.wheels);
    rig.root.updateMatrixWorld(true);
    const body = template.geometries.lod0.body;
    const position = body.getAttribute('position');
    const normal = body.getAttribute('normal');
    const data = body.getAttribute('aPadok');
    const keys = Object.entries(padok.uprights.partIds).sort((a, b) => a[1] - b[1]).map(([key]) => key);
    const point = new THREE.Vector3();
    const shader = new THREE.Vector3();
    const expected = new THREE.Vector3();
    const n = new THREE.Vector3();
    let moved = 0;
    for (let v = 0; v < data.count; v++) {
        const k = Math.round(data.getComponent(v, 2) * 8) - 4;
        if (k < 0 || k > 3) {
            continue;
        }
        const wheel = rig.wheels.find((candidate) => candidate.key === keys[k]);
        const hub = template.wheels[keys[k]].hub;
        point.fromBufferAttribute(position, v);
        // The shader: body.matrix · uCornerMatrix[k] · v, in the root frame.
        shader.copy(point).applyMatrix4(corner.uCornerMatrix.value[k]).applyMatrix4(rig.body.matrix);
        // The wheel: the camber frame carries the point's offset from the rest hub.
        expected.set(point.x - hub[0], point.y - hub[1], point.z - hub[2]).applyMatrix4(wheel.camber.matrixWorld);
        assert.ok(shader.distanceTo(expected) < CORNER_TOLERANCE, `${keys[k]} vertex ${v}: ${shader.distanceTo(expected)}`);
        n.fromBufferAttribute(normal, v).applyMatrix3(new THREE.Matrix3().setFromMatrix4(corner.uCornerMatrix.value[k])).applyMatrix3(new THREE.Matrix3().setFromMatrix4(rig.body.matrix));
        const want = new THREE.Vector3().fromBufferAttribute(normal, v).transformDirection(wheel.camber.matrixWorld);
        assert.ok(n.normalize().distanceTo(want) < 1e-5, 'the normal turns with it');
        moved++;
    }
    assert.ok(moved > 1000, `${moved} upright vertices`);
    paint.dispose();
});

check('updateCornerMatrices allocates nothing per frame (TurboFan probe, with a one-object-per-call control)', () => {
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 1 });
    const leak = probeAllocations(self, 'leak');
    assert.ok(leak > 8, `the control must see garbage (${leak} B/call)`);
    assert.ok(clean <= 1, `${clean} B/call`);
});

// ── Halo ghost, hologram, discs, cockpit ─────────────────────────────────

check('the onboard ghost pillar: translucent, no depth write, the prow colour, and the paint\'s uWet (setCarWet on the paint wets it)', () => {
    const materials = createCarMaterials(template);
    const ghost = makeHaloGhostMaterial(materials.paint);
    assert.equal(ghost.name, 'car-halo-ghost');
    assert.ok(ghost.transparent && ghost.depthWrite === false && ghost.opacity === HALO_GHOST_OPACITY);
    assert.equal(ghost.side, THREE.FrontSide);
    assert.equal(ghost.color.getHex(), linear(regions.palettes.padok.prow).getHex());
    const patch = ghost.userData.patches.find((candidate) => candidate.name === HALO_GHOST_PATCH);
    assert.equal(patch.uniforms.uWet, carMaterialState(materials.paint).uWet, 'one uniform object');
    setCarWet(materials.paints, 1);
    assert.equal(patch.uniforms.uWet.value, 1);
    setCarWet([ghost], 0);
    assert.equal(carMaterialState(materials.paint).uWet.value, 0);
    for (const material of [...materials.all, ghost]) {
        material.dispose();
    }
});

check('the hologram ghost material: additive, no depth write, tinted by uniform; cockpitPosition is the helmet anchor', () => {
    const hologram = makeHologramMaterial(0xfc787c);
    assert.equal(hologram.name, 'car-hologram');
    assert.ok(hologram.transparent && hologram.depthWrite === false && hologram.blending === THREE.AdditiveBlending);
    assert.equal(hologram.uniforms.uTint.value.getHex(), new THREE.Color(0xfc787c).getHex());
    hologram.dispose();
    const anchor = padok.eye.helmetAnchor;
    assert.deepEqual(cockpitPosition(template), { x: anchor[0], y: anchor[1], z: anchor[2] });
});

/**
 * Runs `test` with a minimal canvas document (the number canvas and the
 * blur disc texture draw through it); `calls` records the 2D context.
 *
 * @param {(calls: object[], fonts: object) => Promise<void>|void} test
 * @param {{fontsCheck?: boolean}} [options]
 */
async function withCanvasDocument(test, { fontsCheck = false } = {}) {
    const calls = [];
    let releaseFont;
    const fontLoaded = new Promise((resolve) => {
        releaseFont = resolve;
    });
    const fonts = {
        check: () => fontsCheck,
        load: () => fontLoaded,
        release: () => releaseFont([{ family: 'Exo 2' }]),
    };
    const context = {
        font: '',
        filter: 'none',
        fillStyle: '#000',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        fillRect: (...args) => calls.push({ op: 'fillRect', args, fillStyle: context.fillStyle }),
        fillText: (text, x, y) => calls.push({ op: 'fillText', text, x, y, font: context.font, fillStyle: context.fillStyle, filter: context.filter, align: context.textAlign }),
        measureText: (text) => ({ width: text.length * 0.6 * Number(/([\d.]+)px/.exec(context.font)[1]) }),
        createRadialGradient: () => ({ addColorStop() {} }),
    };
    const previous = globalThis.document;
    globalThis.document = {
        fonts,
        createElement: () => ({ width: 0, height: 0, getContext: () => context }),
    };
    try {
        await test(calls, fonts);
    } finally {
        if (previous === undefined) {
            delete globalThis.document;
        } else {
            globalThis.document = previous;
        }
    }
}

check('blur discs hang in the wheel faces at the rim radius (none without a document)', () => {
    assert.deepEqual(buildBlurDiscs(template.wheels.fl, '#383B40'), []);
});

await withCanvasDocument(() => {
    check('blur discs: two, ±(width/2 − 0.02), CircleGeometry of rimRadius, hidden until the rig shows them', () => {
        const wheel = template.wheels.rl;
        const discs = buildBlurDiscs(wheel, regions.tyre_palettes.padok.rim);
        assert.equal(discs.length, 2);
        assert.equal(discs[0].geometry.parameters.radius, wheel.rimRadius);
        assert.deepEqual(discs.map((disc) => Number(disc.position.x.toFixed(6))), [-(wheel.width / 2 - 0.02), wheel.width / 2 - 0.02].map((x) => Number(x.toFixed(6))));
        assert.ok(discs.every((disc) => disc.visible === false && disc.material.depthWrite === false));
        discs[0].geometry.dispose();
        discs[0].material.dispose();
    });
});

// ── Helmet ───────────────────────────────────────────────────────────────

for (const paletteKey of ['padok', 'dunav']) {
    const helmet = buildHelmet(template, paletteKey);
    const layout = padok.helmet;
    const [rx, ry, rz] = padok.eye.helmetRadii;
    const palette = regions.palettes[paletteKey];
    const zones = {
        shell: linear(palette[layout.shell]),
        visor: linear(layout.visor.tint),
        rim: linear(regions.liveries[paletteKey].visor),
        chin: linear(palette[layout.chin.slot]),
        crest: linear(palette[layout.crest.slot]),
    };
    const position = helmet.geometry.getAttribute('position');
    const colour = helmet.geometry.getAttribute('color');
    const normal = helmet.geometry.getAttribute('normal');
    const faces = [];
    for (let t = 0; t < position.count; t += 3) {
        const c = [0, 1, 2].map((axis) => (position.getComponent(t, axis) + position.getComponent(t + 1, axis) + position.getComponent(t + 2, axis)) / 3);
        const d = [c[0] / rx, c[1] / ry, c[2] / rz];
        faces.push({
            t,
            meridian: (Math.atan2(d[1], d[2]) * 180) / Math.PI,
            radius: Math.hypot(...d),
            elevation: (Math.atan2(d[1], Math.hypot(d[0], d[2])) * 180) / Math.PI,
            azimuth: (Math.atan2(Math.abs(d[0]), d[2]) * 180) / Math.PI,
            x: c[0],
            colour: [colour.getX(t), colour.getY(t), colour.getZ(t)],
        });
    }
    const is = (face, zone) => sameColour(...face.colour, zones[zone]);
    check(`${paletteKey} helmet: one draw (one mesh, one vertex-colour material) at the helmet anchor, ${position.count / 3} triangles, all facing out`, () => {
        assert.equal(helmet.name, 'helmet');
        assert.ok(helmet.isMesh && helmet.material.vertexColors === true && helmet.material.name === 'car-helmet');
        assert.equal(helmet.material.clearcoat, 1);
        assert.equal(buildHelmet(template, paletteKey, { lowPower: true }).material.clearcoat, 0, 'phones: no coat');
        assert.deepEqual(helmet.position.toArray(), layout.anchor);
        assert.equal(helmet.userData.carLight, true);
        const a = new THREE.Vector3();
        const b = new THREE.Vector3();
        const c = new THREE.Vector3();
        for (const face of faces) {
            a.fromBufferAttribute(position, face.t);
            b.fromBufferAttribute(position, face.t + 1);
            c.fromBufferAttribute(position, face.t + 2);
            const winding = b.clone().sub(a).cross(c.clone().sub(a));
            assert.ok(winding.dot(a.clone().add(b).add(c)) > 0, `face ${face.t / 3} winds outward`);
            assert.ok(new THREE.Vector3().fromBufferAttribute(normal, face.t).dot(a) > 0, 'normals point out');
        }
    });
    // The crest sheet is built after the shell: (stations − 1) × (across − 1) quads.
    const crestCount = 48 * 4 * 2;
    const shellFaces = faces.slice(0, faces.length - crestCount);
    const crestFaces = faces.slice(faces.length - crestCount);
    check(`${paletteKey} helmet zones by angle (E10): prow shell, #1A1F2B visor (${layout.visor.elevDeg.join('…')}°, az ≤ ${layout.visor.azimuthMaxDeg}°) inside a ${layout.visorRim.elevDeg.join('…')}° rim, tcam chin`, () => {
        for (const face of shellFaces) {
            const { elevation: e, azimuth: az } = face;
            let zone = 'shell';
            if (az <= layout.visor.azimuthMaxDeg && e >= layout.visor.elevDeg[0] && e <= layout.visor.elevDeg[1]) {
                zone = 'visor';
            } else if (az <= layout.visorRim.azimuthMaxDeg && e >= layout.visorRim.elevDeg[0] && e <= layout.visorRim.elevDeg[1]) {
                zone = 'rim';
            } else if (az <= layout.chin.azimuthMaxDeg && e >= layout.chin.elevDeg[0] && e < layout.chin.elevDeg[1]) {
                zone = 'chin';
            }
            assert.ok(is(face, zone), `face at e ${e.toFixed(1)}°, az ${az.toFixed(1)}° is ${zone}`);
        }
        for (const zone of ['shell', 'visor', 'rim', 'chin']) {
            assert.ok(shellFaces.some((face) => is(face, zone)), `${zone} present`);
        }
    });
    check(`${paletteKey} helmet: the visor is recessed ${layout.visor.recess} m (its rings sit inside the shell)`, () => {
        const mean = (rx + ry + rz) / 3;
        let recessed = 0;
        for (let v = 0; v < position.count; v++) {
            const p = [position.getX(v), position.getY(v), position.getZ(v)];
            const r = Math.hypot(p[0] / rx, p[1] / ry, p[2] / rz);
            const e = (Math.asin(Math.max(-1, Math.min(1, p[1] / ry / r))) * 180) / Math.PI;
            const az = (Math.atan2(Math.abs(p[0] / rx), p[2] / rz) * 180) / Math.PI;
            if (r < 1 - 1e-6 && Math.abs(r - (1 - layout.visor.recess / mean)) < 1e-6) {
                recessed++;
                assert.ok(e > layout.visor.elevDeg[0] - 0.01 && e < layout.visor.elevDeg[1] + 0.01 && az <= layout.visor.azimuthMaxDeg + 0.01);
            }
        }
        assert.ok(recessed > 0);
    });
    check(`${paletteKey} helmet crest (E1): a constant-width stripe in the crown colour, ${layout.crest.fromDeg}° → ${layout.crest.toDeg}° along the top meridian, proud, square ends; no crown dot`, () => {
        assert.ok(crestFaces.length > 0);
        const half = layout.crest.width / 2;
        let from = Infinity;
        let to = -Infinity;
        for (const face of crestFaces) {
            assert.ok(is(face, 'crest'), 'crest faces are the crown colour');
            assert.ok(Math.abs(face.x) <= half + 1e-9, 'within the stripe width');
            assert.ok(face.radius > 1, 'proud of the shell');
            from = Math.min(from, face.meridian);
            to = Math.max(to, face.meridian);
        }
        assert.ok(from >= layout.crest.fromDeg - 1e-6 && from < layout.crest.fromDeg + 3, `starts at ${from}`);
        assert.ok(to <= layout.crest.toDeg + 1e-6 && to > layout.crest.toDeg - 3, `ends at ${to}`);
        for (const face of shellFaces) {
            assert.ok(!is(face, 'crest') || sameColour(...face.colour, zones.shell), `a shell face carries the crown colour at e ${face.elevation.toFixed(1)}° (a crown disc)`);
        }
        const top = shellFaces.filter((face) => face.elevation > 76);
        assert.ok(top.length > 0 && top.every((face) => is(face, 'shell')), 'the crown is plain shell under the crest');
    });
    helmet.geometry.dispose();
    helmet.material.dispose();
}

// ── Rival number canvas ──────────────────────────────────────────────────

check('createNumberTexture is null without a document (Node)', () => {
    assert.equal(createNumberTexture(template, 'slanchogled', { code: 'КОЛ' }), null);
});

/**
 * WCAG 2 contrast of two sRGB hex colours, written out here (not through
 * carPaint) so the ink check does not grade the code with its own helper.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function wcagContrast(a, b) {
    const luminance = (hex) => {
        const [r, g, bl] = [1, 3, 5]
            .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
            .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    };
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
}

/** The islands a rival's canvas draws into, and the spec §4.5 floor for their ink. */
const NUMBER_ISLANDS = ['number_fin', 'number_nose', 'driver_code'];
const NUMBER_INK_FLOOR = 4.5;

check('numberIslandSlots: each number island sits on the majority region of the LOD0 flag-3 vertices in it (recounted here)', () => {
    const names = Object.fromEntries(Object.entries(regions.ids).map(([name, id]) => [id, name]));
    const tallies = {};
    for (const geometry of Object.values(template.geometries.lod0)) {
        // The LOD0 lenses are paint since W5-4 but carry no UVs (and no number flag).
        if (geometry.userData.padokKind !== 'paint' || !geometry.getAttribute('uv')) continue;
        const uv = geometry.getAttribute('uv');
        const data = geometry.getAttribute('aPadok');
        for (let v = 0; v < uv.count; v++) {
            if (Math.round(data.getComponent(v, 1) * 4) !== padok.finishFlags.number) continue;
            for (const island of NUMBER_ISLANDS) {
                const rect = padok.numbers.islands[island];
                const u = uv.getX(v);
                const w = uv.getY(v);
                if (u < rect[0] - 1e-3 || u > rect[2] + 1e-3 || w < rect[1] - 1e-3 || w > rect[3] + 1e-3) continue;
                const slot = names[Math.round(data.getComponent(v, 3) * 8)];
                tallies[island] ??= {};
                tallies[island][slot] = (tallies[island][slot] ?? 0) + 1;
            }
        }
    }
    const expected = Object.fromEntries(NUMBER_ISLANDS.map((island) => [island, Object.entries(tallies[island] ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0]]));
    for (const island of NUMBER_ISLANDS) {
        assert.ok(expected[island], `${island}: flag-3 vertices in the island`);
    }
    assert.deepEqual({ ...template.numberIslandSlots }, expected);
    assert.ok(Object.isFrozen(template.numberIslandSlots));
});

await withCanvasDocument(async (calls) => {
    const rows = [];
    for (const paletteKey of regions.rivals) {
        calls.length = 0;
        createNumberTexture(template, paletteKey, { code: 'КОЛ' }).dispose();
        const inks = inksOf(padok, paletteKey);
        for (const island of NUMBER_ISLANDS) {
            const rect = padok.numbers.islands[island];
            const call = calls.find((candidate) => candidate.op === 'fillText' && Math.abs(candidate.x - ((rect[0] + rect[2]) / 2) * 1024) < 1e-6);
            const surface = regions.palettes[paletteKey][template.numberIslandSlots[island]];
            rows.push({ paletteKey, island, fill: call?.fillStyle, light: wcagContrast(inks.r, surface), dark: wcagContrast(inks.b, surface) });
        }
    }
    check(`every rival island is drawn in the higher-contrast ink against the slot under it, >= ${NUMBER_INK_FLOOR}:1 (spec §4.5; five rivals × fin, nose, code)`, () => {
        for (const { paletteKey, island, fill, light, dark } of rows) {
            const chosen = fill === 'rgb(255,0,0)' ? light : fill === 'rgb(0,0,255)' ? dark : Number.NaN;
            assert.equal(chosen, Math.max(light, dark), `${paletteKey} ${island}: ${fill} (light ${light.toFixed(2)}, dark ${dark.toFixed(2)})`);
            assert.ok(chosen >= NUMBER_INK_FLOOR, `${paletteKey} ${island}: ${chosen.toFixed(2)}:1`);
        }
        const codeFill = (key) => rows.find((row) => row.paletteKey === key && row.island === 'driver_code').fill;
        assert.equal(codeFill('slanchogled'), 'rgb(255,0,0)', 'Слънчоглед: the light code on the brown prow');
        assert.equal(codeFill('pirin'), 'rgb(255,0,0)', 'Пирин: the light code on the slate prow');
    });
});

await withCanvasDocument(async (calls, fonts) => {
    for (const [paletteKey, numberFill] of [['slanchogled', 'rgb(0,0,255)'], ['dunav', 'rgb(255,0,0)']]) {
        calls.length = 0;
        const texture = createNumberTexture(template, paletteKey, { code: 'КОЛ' });
        check(`${paletteKey}: the number canvas: 1024 × 256, flipY false, NoColorSpace, number ${regions.liveries[paletteKey].number} in the fin and nose islands (${numberFill === 'rgb(255,0,0)' ? 'light (R)' : 'dark (B)'} ink) and the code in driver_code (light (R) ink on the prow)`, () => {
            assert.ok(texture?.isCanvasTexture);
            assert.deepEqual([texture.image.width, texture.image.height], [1024, 256]);
            assert.equal(texture.flipY, false);
            assert.equal(texture.colorSpace, THREE.NoColorSpace);
            const texts = calls.filter((call) => call.op === 'fillText');
            assert.equal(texts.length, 3);
            for (const call of texts) {
                assert.equal(call.fillStyle, call.text === 'КОЛ' ? 'rgb(255,0,0)' : numberFill);
                assert.equal(call.filter, 'blur(1px)', 'a soft edge for the 0.5 contour');
                assert.equal(call.align, 'center');
                assert.match(call.font, /^700 [\d.]+px Arial$/, 'Arial 700 until Exo 2 loads');
            }
            const islands = padok.numbers.islands;
            for (const [island, text] of [['number_fin', String(regions.liveries[paletteKey].number)], ['number_nose', String(regions.liveries[paletteKey].number)], ['driver_code', 'КОЛ']]) {
                const rect = islands[island];
                const call = texts.find((candidate) => candidate.text === text && Math.abs(candidate.x - ((rect[0] + rect[2]) / 2) * 1024) < 1e-6);
                assert.ok(call, `${island}: '${text}' centred`);
                assert.ok(call.y > rect[1] * 256 && call.y < rect[3] * 256, `${island}: the baseline inside the island`);
            }
        });
        const version = texture.version;
        fonts.release();
        await new Promise((resolve) => setTimeout(resolve, 0));
        check(`${paletteKey}: redrawn in Exo 2 900 once the page's font loads`, () => {
            assert.ok(texture.version > version);
            const last = calls.filter((call) => call.op === 'fillText').at(-1);
            assert.match(last.font, /^900 [\d.]+px "Exo 2", Arial$/);
        });
        const materials = createCarMaterials(template, { paletteKey, numberTexture: texture });
        check(`${paletteKey}: the rival's paint samples its canvas for flag 3 only (uMarksOn 0, uNumberOn 1) and disposing the paint disposes the canvas`, () => {
            const uniforms = carMaterialState(materials.paint).uniforms;
            assert.equal(uniforms.uNumberTex.value, texture);
            assert.equal(uniforms.uMarksOn.value, 0);
            assert.equal(uniforms.uNumberOn.value, 1);
            let disposed = false;
            texture.addEventListener('dispose', () => {
                disposed = true;
            });
            materials.paint.dispose();
            assert.ok(disposed);
        });
    }
});

// ── Tier R ───────────────────────────────────────────────────────────────

check('tier R: shallow clones share position / normal / index, own a colour (decode × AO), are cached and shared; the material is stock', () => {
    const body = template.geometries.lod0.body;
    const rescue = rescueGeometry(template, body, 'pirin');
    assert.equal(rescueGeometry(template, body, 'pirin'), rescue, 'cached per (geometry, palette)');
    assert.notEqual(rescueGeometry(template, body, 'padok'), rescue);
    assert.equal(rescue.getAttribute('position'), body.getAttribute('position'));
    assert.equal(rescue.getAttribute('normal'), body.getAttribute('normal'));
    assert.equal(rescue.index, body.index);
    assert.equal(rescue.getAttribute('color').count, body.getAttribute('position').count);
    assert.equal(rescue.userData.shared, true);
    const material = createRescueMaterial();
    assert.equal(material.name, 'car-rescue');
    assert.equal(material.vertexColors, true);
    assert.equal(material.userData.patches, undefined, 'no custom shader on the rescue tier');
    const trim = rescueGeometry(template, template.geometries.lod0.headrest, 'padok');
    const data = template.geometries.lod0.headrest.getAttribute('aPadok');
    const trimColour = linear(regions.liveries.padok.trim);
    assert.ok(Math.abs(trim.getAttribute('color').getX(0) - trimColour.r * data.getComponent(0, 0)) < 1e-6, 'trim × AO');
    // The LOD0 lenses (paint since W5-4) decode through part 8 to the same lens colours × AO as wave 4's 'lights' branch.
    const lightsGeometry = template.geometries.lod0.lights;
    const lights = rescueGeometry(template, lightsGeometry, 'padok');
    assert.equal(lights.userData.padokKind, 'paint');
    const lensData = lightsGeometry.getAttribute('aPadok');
    const lensTable = lightColours(padok).map(linear);
    for (let v = 0; v < lensData.count; v++) {
        const lens = lensTable[Math.round(lensData.getComponent(v, 3) * 8)];
        const ao = lensData.getComponent(v, 0);
        assert.ok(sameColour(lights.getAttribute('color').getX(v), lights.getAttribute('color').getY(v), lights.getAttribute('color').getZ(v), { r: lens.r * ao, g: lens.g * ao, b: lens.b * ao }, 1e-6), `lens vertex ${v}`);
    }
    const tyre = rescueGeometry(template, template.geometries.tyres.lod0.fl, 'padok');
    assert.equal(tyre.userData.padokKind, 'tyre');
    material.dispose();
});

// ── Number size drift guard ──────────────────────────────────────────────

/**
 * The shipped GLB's marks atlas, decoded to RGBA (sharp).
 *
 * @returns {Promise<{data: Buffer, info: {width: number, height: number}}>}
 */
async function decodedAtlas() {
    const glb = readFileSync(CAR_GLB_URL);
    const jsonLength = glb.readUInt32LE(12);
    const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
    const bin = glb.subarray(28 + jsonLength);
    const view = json.bufferViews[json.images[0].bufferView];
    const webp = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    return sharp(webp).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}

{
    // Padok's own glyphs in the atlas (SDF >= 0.5 in any channel) against the canvas sizing a rival gets
    // (NUMBER_CAP_SHARE × island height). Digits ("26") overshoot the cap by their round tops and bottoms;
    // the code's first letter (П: flat top and baseline) is exactly the cap. A generator size change of
    // more than a few percent fails here instead of silently shrinking or growing the rivals' numbers.
    const { data, info } = await decodedAtlas();
    const inked = (x, y) => {
        const at = (y * info.width + x) * 4;
        return Math.max(data[at], data[at + 1], data[at + 2]) >= 128;
    };
    const inkHeight = ([x0, y0, width, height], columns = 1) => {
        let left = Infinity;
        let right = -1;
        for (let y = y0; y < y0 + height; y++) {
            for (let x = x0; x < x0 + width; x++) {
                if (inked(x, y)) {
                    left = Math.min(left, x);
                    right = Math.max(right, x);
                }
            }
        }
        const limit = left + (right - left) * columns;
        let top = Infinity;
        let bottom = -1;
        for (let y = y0; y < y0 + height; y++) {
            for (let x = left; x <= limit; x++) {
                if (inked(x, y)) {
                    top = Math.min(top, y);
                    bottom = Math.max(bottom, y);
                }
            }
        }
        return bottom - top + 1;
    };
    const islands = padok.marks.islands;
    const ratio = (island, columns) => inkHeight(islands[island].rect, columns) / (NUMBER_CAP_SHARE[island] * islands[island].rect[3]);
    const ratios = { number_fin: ratio('number_fin'), number_nose: ratio('number_nose'), driver_code: ratio('driver_code', 0.2) };
    const detail = Object.entries(ratios).map(([island, value]) => `${island} ${value.toFixed(3)}`).join(', ');
    check(`NUMBER_CAP_SHARE matches the shipped atlas: digit height / cap 1.00–1.07 (fin, nose), the code's П / cap 0.97–1.03 (${detail})`, () => {
        for (const island of ['number_fin', 'number_nose']) {
            assert.ok(ratios[island] >= 1 && ratios[island] <= 1.07, `${island}: ${ratios[island].toFixed(3)} (the generator's number size changed? update NUMBER_CAP_SHARE)`);
        }
        assert.ok(ratios.driver_code >= 0.97 && ratios.driver_code <= 1.03, `driver_code: ${ratios.driver_code.toFixed(3)} (the generator's code size changed? update NUMBER_CAP_SHARE)`);
    });
}

// ── GPU ──────────────────────────────────────────────────────────────────

/**
 * The template's geometries and the decoded atlas as one binary payload
 * plus a JSON header (the browser rebuilds the template synchronously).
 *
 * @returns {Promise<{header: object, blob: Buffer}>}
 */
async function gpuPayload() {
    const parts = [];
    let offset = 0;
    const add = (array) => {
        const pad = (4 - (offset % 4)) % 4;
        if (pad) {
            parts.push(Buffer.alloc(pad));
            offset += pad;
        }
        const at = offset;
        parts.push(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
        offset += array.byteLength;
        return at;
    };
    const entry = (geometry) => ({
        attributes: Object.fromEntries(Object.entries(geometry.attributes).map(([name, attribute]) => [name, {
            offset: add(attribute.array),
            type: attribute.array.constructor.name,
            count: attribute.count,
            itemSize: attribute.itemSize,
            normalized: attribute.normalized,
        }])),
        index: geometry.index ? { offset: add(geometry.index.array), type: geometry.index.array.constructor.name, count: geometry.index.count } : null,
        userData: { padokNode: geometry.userData.padokNode, padokKind: geometry.userData.padokKind },
    });
    const map = (record) => Object.fromEntries(Object.entries(record).map(([key, geometry]) => [key, entry(geometry)]));
    const { data, info } = await decodedAtlas();
    const header = {
        padok,
        geometries: {
            lod0: map(template.geometries.lod0),
            lod1: map(template.geometries.lod1),
            lod2: map(template.geometries.lod2),
            tyres: { lod0: map(template.geometries.tyres.lod0), lod1: map(template.geometries.tyres.lod1) },
            proxy: entry(template.geometries.proxy),
        },
        wheels: template.wheels,
        axles: template.axles,
        tyreWidth: template.tyreWidth,
        bounds: [template.bounds.min.toArray(), template.bounds.max.toArray()],
        lightCentroids: [...template.lightCentroids],
        numberIslandSlots: template.numberIslandSlots,
        uvTransform: template.uvTransform,
        atlas: { offset: add(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), width: info.width, height: info.height },
    };
    return { header, blob: Buffer.concat(parts) };
}

/**
 * Browser side: synchronous (--dump-dom), so the payload comes through
 * synchronous XHR. Ambient light at π gives albedo × AO on screen (no
 * env, no direct light), which the pixel checks read.
 */
const GPU_MODULE = `
const SHOTS = ${JSON.stringify(Boolean(process.env.PADOK_OWN_CAR_SHOTS))};
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { record, finish, fail, attach } from '/padok-harness.js';
import * as CM from '/game/carModel.js';
import * as Car from '/game/car.js';
import { createCarEffects } from '/game/carEffects.js';
import { createCarLightUniforms, installCarLightPatch } from '/game/carLightPatch.js';
import { createWearPatches } from '/game/carWearPatches.js';

function fetchSync(url, binary) {
    const request = new XMLHttpRequest();
    request.open('GET', url, false);
    if (binary) request.overrideMimeType('text/plain; charset=x-user-defined');
    request.send();
    if (!binary) return JSON.parse(request.responseText);
    const text = request.responseText;
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
    return bytes.buffer;
}

try {
    const header = fetchSync('/car-payload.json', false);
    const blob = fetchSync('/car-payload.bin', true);
    const TYPES = { Float32Array, Uint8Array, Uint16Array, Uint32Array, Int16Array, Int8Array };
    const geometryOf = (entry) => {
        const geometry = new THREE.BufferGeometry();
        for (const [name, a] of Object.entries(entry.attributes)) {
            geometry.setAttribute(name, new THREE.BufferAttribute(new TYPES[a.type](blob, a.offset, a.count * a.itemSize), a.itemSize, a.normalized));
        }
        if (entry.index) geometry.setIndex(new THREE.BufferAttribute(new TYPES[entry.index.type](blob, entry.index.offset, entry.index.count), 1));
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        geometry.userData = { ...entry.userData, shared: true };
        return geometry;
    };
    const mapOf = (record) => Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, geometryOf(entry)]));
    const atlas = new THREE.DataTexture(new Uint8Array(blob, header.atlas.offset, header.atlas.width * header.atlas.height * 4), header.atlas.width, header.atlas.height, THREE.RGBAFormat);
    atlas.colorSpace = THREE.NoColorSpace;
    atlas.generateMipmaps = true;
    atlas.minFilter = THREE.LinearMipmapLinearFilter;
    atlas.magFilter = THREE.LinearFilter;
    atlas.needsUpdate = true;
    const template = {
        contract: 1,
        padok: header.padok,
        geometries: {
            lod0: mapOf(header.geometries.lod0),
            lod1: mapOf(header.geometries.lod1),
            lod2: mapOf(header.geometries.lod2),
            tyres: { lod0: mapOf(header.geometries.tyres.lod0), lod1: mapOf(header.geometries.tyres.lod1) },
            proxy: geometryOf(header.geometries.proxy),
        },
        wheels: header.wheels,
        axles: header.axles,
        tyreWidth: header.tyreWidth,
        bounds: new THREE.Box3(new THREE.Vector3(...header.bounds[0]), new THREE.Vector3(...header.bounds[1])),
        lightCentroids: new Map(header.lightCentroids),
        numberIslandSlots: Object.freeze(header.numberIslandSlots),
        atlas,
        uvTransform: header.uvTransform,
        rescueColours: new Map(),
    };

    const canvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const gl = renderer.getContext();

    /** One car: its LOD levels on wheel pivots (the rig's shape), helmet and corner patch. */
    function car(paletteKey, options) {
        const materials = CM.createCarMaterials(template, { paletteKey, ...options });
        const corner = CM.applyCornerPatch(materials.paint);
        const root = new THREE.Group();
        const body = new THREE.Group();
        const unsprung = new THREE.Group();
        root.add(body, unsprung);
        const levels = (options.levels ?? [0]).map((level) => {
            const parts = CM.buildCarParts(template, { level, materials, ...options });
            body.add(parts.body);
            return parts;
        });
        const wheels = Object.values(template.wheels).map((wheel) => {
            const steer = new THREE.Group();
            steer.position.fromArray(wheel.hub);
            const camber = new THREE.Group();
            camber.rotation.z = wheel.side * (wheel.axle === 'front' ? 2.5 : 1.5) * Math.PI / 180;
            steer.add(camber);
            unsprung.add(steer);
            for (const parts of levels) {
                if (parts.tyres && options.tyres !== false) camber.add(parts.tyres[wheel.key]);
            }
            steer.rotation.y = wheel.axle === 'front' ? 0.25 : 0;
            return { key: wheel.key, axle: wheel.axle, side: wheel.side, steer, camber };
        });
        CM.updateCornerMatrices(corner, body, wheels);
        if (options.helmet !== false) body.add(CM.buildHelmet(template, paletteKey, options));
        return { root, body, materials, levels };
    }

    const black = new THREE.Color(0x000000);
    function stage(lit) {
        const scene = new THREE.Scene();
        scene.background = black;
        if (lit) scene.add(new THREE.AmbientLight(0xffffff, Math.PI));
        return scene;
    }
    /** An orthographic view of a box (body frame) from a side: 'top', '+x' or 'rear'. */
    function view(box, from) {
        const centre = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const half = Math.max(size.x, size.y, size.z) * 0.6 + 0.01;
        const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.01, 50);
        const offset = { top: [0, 10, 0], '+x': [10, 0, 0], rear: [0, 0, -10] }[from];
        camera.position.copy(centre).add(new THREE.Vector3(...offset));
        if (from === 'top') camera.up.set(0, 0, 1);
        camera.lookAt(centre);
        return camera;
    }
    function shot(scene, camera, size = 128, name = null) {
        renderer.setSize(size, size, false);
        renderer.render(scene, camera);
        const pixels = new Uint8Array(size * size * 4);
        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        if (name && SHOTS) attach(size + ':' + name, pixels);
        return pixels;
    }
    function count(pixels, test) {
        let n = 0;
        for (let i = 0; i < pixels.length; i += 4) if (test(pixels[i], pixels[i + 1], pixels[i + 2])) n++;
        return n;
    }
    /** The LOD0 body's positions whose vertex has this flag and whose baked UV is in this island. */
    function islandBox(island, flag, level = 0) {
        const body = template.geometries['lod' + level].body;
        const uv = body.getAttribute('uv');
        const data = body.getAttribute('aPadok');
        const position = body.getAttribute('position');
        const rect = template.padok.marks.islands[island].rect;
        const box = new THREE.Box3();
        const p = new THREE.Vector3();
        for (let v = 0; v < uv.count; v++) {
            if (Math.round(data.getComponent(v, 1) * 4) !== flag) continue;
            const x = uv.getX(v) * 2048, y = uv.getY(v) * 512;
            if (x < rect[0] || x > rect[0] + rect[2] || y < rect[1] || y > rect[1] + rect[3]) continue;
            if ((island === 'number_fin' || island === 'driver_code') && position.getX(v) < 0) continue;
            box.expandByPoint(p.fromBufferAttribute(position, v));
        }
        return box;
    }

    // 1. Every car program compiles and links: player desktop + phone, a rival at LOD0 / 1 / 2 with its
    //    number canvas, the ghost (LOD1 hologram), the halo ghost pillar, tier R, helmets, blur discs.
    const world = stage(true);
    const player = car('padok', { marks: true, numberTexture: template.atlas, levels: [0] });
    const phonePlayer = car('padok', { lowPower: true, marks: true, numberTexture: template.atlas, levels: [0, 1, 2] });
    const numbers = CM.createNumberTexture(template, 'slanchogled', { code: 'КОЛ' });
    const rival = car('slanchogled', { numberTexture: numbers, levels: [0, 1, 2] });
    const phoneRival = car('lavandula', { lowPower: true, levels: [1, 2] });
    const ghostMaterial = CM.makeHologramMaterial(0xfc787c);
    const ghost = new THREE.Group();
    ghost.add(new THREE.Mesh(template.geometries.lod1.body, ghostMaterial));
    for (const [key, geometry] of Object.entries(template.geometries.tyres.lod1)) {
        const mesh = new THREE.Mesh(geometry, ghostMaterial);
        mesh.position.fromArray(template.wheels[key].hub);
        ghost.add(mesh);
    }
    const pillar = player.levels[0].parts.haloPillar.clone();
    pillar.material = CM.makeHaloGhostMaterial(player.materials.paint);
    pillar.renderOrder = CM.HALO_GHOST_ORDER;
    player.body.add(pillar);
    const rescueMaterial = CM.createRescueMaterial();
    const rescue = new THREE.Group();
    for (const mesh of [...player.levels[0].body.children]) {
        rescue.add(new THREE.Mesh(CM.rescueGeometry(template, mesh.geometry, 'padok'), rescueMaterial));
    }
    const discs = CM.buildBlurDiscs(template.wheels.fl, template.padok.regions.tyre_palettes.padok.rim);
    for (const disc of discs) disc.visible = true;
    const offsets = [[0, 0], [3, 0], [6, 0], [9, 0], [12, 0], [15, 0]];
    [player.root, phonePlayer.root, rival.root, phoneRival.root, ghost, rescue].forEach((object, i) => {
        object.position.set(offsets[i][0], 0, offsets[i][1]);
        world.add(object);
    });
    for (const disc of discs) world.add(disc);
    for (const set of [player, phonePlayer, rival, phoneRival]) CM.setCarWet(set.materials.all, 1);
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    camera.position.set(7, 6, 14);
    camera.lookAt(7, 0, 0);
    renderer.compile(world, camera);
    renderer.setSize(96, 96, false);
    renderer.render(world, camera);
    const programs = renderer.info.programs;
    const broken = programs.filter((program) => program.diagnostics && program.diagnostics.runnable === false);
    record('every car program compiles and links (desktop, phone, tier R)', broken.length === 0, broken.map((p) => p.name + ': ' + (p.diagnostics.fragmentShader.log || p.diagnostics.vertexShader.log || p.diagnostics.programLog)).join(' | '));
    const names = new Set(programs.map((program) => program.name));
    const wanted = ['car-paint', 'car-wheel', 'car-helmet', 'car-hologram', 'car-halo-ghost', 'car-rescue'];
    record('the car programs are there: ' + wanted.join(', ') + '; no car-lights (W5-4: the LOD0 lenses are paint)', wanted.every((name) => names.has(name)) && !names.has('car-lights'), [...names].join(','));
    const paintPrograms = programs.filter((program) => program.name === 'car-paint').length;
    record('car-paint: one program per tier for every car (desktop player + rival, phone player + rival: 2)', paintPrograms === 2, String(paintPrograms));
    record('no GL error', gl.getError() === gl.NO_ERROR);
    for (const set of [player, phonePlayer, rival, phoneRival]) CM.setCarWet(set.materials.all, 0);

    // 1b. The programs the game ships, built by the game's own code: car.js rigs under a PMREM
    //     environment (USE_ENVMAP, so the AO patch's specular-occlusion branch compiles), the player
    //     (desktop and phone) with carEffects' dirt, the wear patches (marbles, front tyre wear) and the
    //     car-light patch on paint and tyres; a desktop rival with its number canvas and carEffects as
    //     Game builds it; a phone rival (LOD1 / LOD2). Dry and wet.
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    const before = new Set(renderer.info.programs);
    const shipped = new THREE.Scene();
    shipped.background = black;
    shipped.environment = envTexture;
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(4, 8, 3);
    shipped.add(sun, new THREE.AmbientLight(0xffffff, 0.2));
    const carLightUniforms = createCarLightUniforms();
    function shippedPlayer(lowPower) {
        const rig = Car.buildCar();
        Car.attachCarTemplate(rig, template, { lowPower, environment: envTexture });
        createCarEffects(rig, { lowPower });
        createWearPatches(rig, { lowPower });
        for (const material of [...rig.paintMaterials, ...rig.wheelMaterials]) {
            installCarLightPatch(material, carLightUniforms, { lowPower, halo: true });
        }
        return rig;
    }
    const shippedRigs = [
        shippedPlayer(false),
        shippedPlayer(true),
        Car.buildOpponentRigFromTemplate(template, 'lazur', { environment: envTexture, code: 'ЛАЗ' }),
        Car.buildOpponentRigFromTemplate(template, 'pirin', { lowPower: true, environment: envTexture }),
    ];
    createCarEffects(shippedRigs[2], { isPlayer: false });
    shippedRigs.forEach((rig, i) => {
        rig.root.position.set(i * 3, 0, 0);
        shipped.add(rig.root);
    });
    const shippedCamera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    shippedCamera.position.set(4.5, 5, 12);
    shippedCamera.lookAt(4.5, 0.4, 0);
    const shippedPixels = [];
    for (const wet of [0, 1]) {
        for (const rig of shippedRigs) rig.setWet(wet);
        renderer.compile(shipped, shippedCamera);
        shippedPixels.push(count(shot(shipped, shippedCamera, 128, 'shipped-' + (wet ? 'wet' : 'dry')), (r, g, b) => r + g + b > 30));
    }
    const shippedPrograms = renderer.info.programs.filter((program) => !before.has(program));
    const shippedBroken = shippedPrograms.filter((program) => program.diagnostics && program.diagnostics.runnable === false);
    record('the shipped car programs compile and link: env-mapped paint and tyres with dirt, marbles, tyre wear and car-light (desktop, phone), rivals', shippedBroken.length === 0 && shippedPrograms.length > 0, shippedBroken.map((p) => p.name + ': ' + (p.diagnostics.fragmentShader.log || p.diagnostics.programLog)).join(' | ') || shippedPrograms.length + ' programs');
    const fragmentOf = (program) => {
        const shader = gl.getAttachedShaders(program.program).find((candidate) => gl.getShaderParameter(candidate, gl.SHADER_TYPE) === gl.FRAGMENT_SHADER);
        return gl.getShaderSource(shader) ?? '';
    };
    const shippedPaint = shippedPrograms.filter((program) => program.name === 'car-paint').map(fragmentOf);
    const envPaint = shippedPaint.filter((source) => source.includes('#define USE_ENVMAP') && source.includes('computeSpecularOcclusion( padokDotNV'));
    const playerPaint = shippedPaint.filter((source) => source.includes('carDirt') && source.includes('uMarbles') && source.includes('uHaloA'));
    record('every shipped car-paint program has the envMap and the specular occlusion of the AO patch; the player programs carry dirt, marbles and car-light (desktop + phone)',shippedPaint.length > 0 && envPaint.length === shippedPaint.length && playerPaint.length >= 2, 'paint ' + shippedPaint.length + ', env ' + envPaint.length + ', player ' + playerPaint.length);
    const shippedTyres = shippedPrograms.filter((program) => program.name === 'car-wheel').map(fragmentOf);
    record('the shipped tyre programs: envMap on all, tyre wear and car-light on the front tyres of the player',shippedTyres.length > 0 && shippedTyres.every((source) => source.includes('#define USE_ENVMAP')) && shippedTyres.some((source) => source.includes('uTyreWear') && source.includes('uHaloA')), shippedTyres.length + ' tyre programs');
    record('the shipped cars draw dry and wet, no GL error', shippedPixels.every((n) => n > 400) && gl.getError() === gl.NO_ERROR, shippedPixels.join(' / '));
    for (const rig of shippedRigs) {
        shipped.remove(rig.root);
        rig.dispose?.();
    }
    envTexture.dispose();

    // 2. The player's engine-cover wordmark through the baked UVs: white ink on the crown, gone with uMarksOn 0.
    const coverBox = islandBox('wordmark_engine_cover', template.padok.finishFlags.marks);
    const markStage = stage(true);
    const solo = car('padok', { marks: true, numberTexture: template.atlas, levels: [0], helmet: false, tyres: false });
    markStage.add(solo.root);
    const markCamera = view(coverBox, 'top');
    const isInk = (r, g, b) => r > 160 && g > 160 && b > 160;
    const isRed = (r, g, b) => r > 150 && g < 70 && b < 70;
    const marked = shot(markStage, markCamera, 128, 'wordmark');
    const paintUniforms = CM.carMaterialState(solo.materials.paint).uniforms;
    paintUniforms.uMarksOn.value = 0;
    const plain = shot(markStage, markCamera);
    paintUniforms.uMarksOn.value = 1;
    const ink = count(marked, isInk);
    record('player LOD0: the engine-cover „Падок." wordmark shows in white ink on the red crown (atlas + baked UVs + SDF)', ink > 150 && count(marked, isRed) > 300 && count(plain, isInk) < ink / 10, 'ink ' + ink + ', red ' + count(marked, isRed) + ', ink with marks off ' + count(plain, isInk));
    // 2b. Step 7 W2.5 (cars-02 / P4): the phone player car is LOD1 in chase; its lockup comes through the LOD1 island
    //     (phone paint: the fixed-width SDF edge), on the same paint material.
    const coverBox1 = islandBox('wordmark_engine_cover_lod1', template.padok.finishFlags.marks, 1);
    const markStage1 = stage(true);
    const solo1 = car('padok', { lowPower: true, marks: true, numberTexture: template.atlas, levels: [1], helmet: false, tyres: false });
    markStage1.add(solo1.root);
    const markCamera1 = view(coverBox1, 'top');
    const marked1 = shot(markStage1, markCamera1, 128, 'wordmark-lod1');
    const paintUniforms1 = CM.carMaterialState(solo1.materials.paint).uniforms;
    paintUniforms1.uMarksOn.value = 0;
    const plain1 = shot(markStage1, markCamera1);
    paintUniforms1.uMarksOn.value = 1;
    const ink1 = count(marked1, isInk);
    record('phone player LOD1 (W2.5): the engine-cover „Падок." lockup shows in white ink on the red crown through its LOD1 island', !coverBox1.isEmpty() && ink1 > 150 && count(marked1, isRed) > 300 && count(plain1, isInk) < ink1 / 10, 'ink ' + ink1 + ', red ' + count(marked1, isRed) + ', ink with marks off ' + count(plain1, isInk));

    // 3. A rival's canvas number on its fin (flag 3 through the same UVs), gone with uNumberOn 0.
    const finBox = islandBox('number_fin', template.padok.finishFlags.number);
    const finStage = stage(true);
    const finRival = car('slanchogled', { numberTexture: CM.createNumberTexture(template, 'slanchogled', { code: 'КОЛ' }), levels: [0], helmet: false, tyres: false });
    finStage.add(finRival.root);
    const finCamera = view(finBox, '+x');
    const isDark = (r, g, b) => r < 60 && g < 60 && b < 60;
    const isCrown = (r, g, b) => r > 200 && g > 120 && b < 80;
    const withNumber = shot(finStage, finCamera, 128, 'fin-number');
    const finUniforms = CM.carMaterialState(finRival.materials.paint).uniforms;
    finUniforms.uNumberOn.value = 0;
    const withoutNumber = shot(finStage, finCamera);
    finUniforms.uNumberOn.value = 1;
    const darkGain = count(withNumber, isDark) - count(withoutNumber, isDark);
    record('rival LOD0: its canvas number 9 shows dark on the yellow fin (flag 3, E28: no matrix on the canvas)', darkGain > 60 && count(withNumber, isCrown) > 200, 'dark pixels gained ' + darkGain + ', crown ' + count(withNumber, isCrown));

    // 3b. The same canvas puts the driver code in the LIGHT ink on Слънчоглед's brown prow (spec §4.5: the
    //     dark number ink would be 3.03:1 there).
    const codeCamera = view(islandBox('driver_code', template.padok.finishFlags.number).expandByScalar(0.02), '+x');
    const isLight = (r, g, b) => r > 190 && g > 190 && b > 180;
    const withCode = shot(finStage, codeCamera, 128, 'driver-code');
    finUniforms.uNumberOn.value = 0;
    const withoutCode = shot(finStage, codeCamera);
    finUniforms.uNumberOn.value = 1;
    const lightGain = count(withCode, isLight) - count(withoutCode, isLight);
    const codeDarkGain = count(withCode, isDark) - count(withoutCode, isDark);
    record('rival LOD0: its driver code shows in the light ink on the brown prow, not the dark number ink', lightGain > 15 && codeDarkGain < lightGain / 4, 'light pixels gained ' + lightGain + ', dark gained ' + codeDarkGain);

    // 4. LOD1 lenses: part 8 glows by light id, unlit (no light at all on the stage).
    const lensStage = stage(false);
    const lensCar = car('lazur', { levels: [1], helmet: false, tyres: false });
    lensStage.add(lensCar.root);
    const rearBox = new THREE.Box3();
    const mirrorBox = new THREE.Box3();
    for (const id of [...template.padok.lights.endplate.ids, template.padok.lights.rain.id]) rearBox.expandByPoint(new THREE.Vector3(...template.lightCentroids.get(id).position));
    mirrorBox.expandByPoint(new THREE.Vector3(...template.lightCentroids.get(template.padok.lights.mirror.ids[0]).position)).expandByScalar(0.12);
    const rear = shot(lensStage, view(rearBox.expandByScalar(0.1), 'rear'), 256, 'lod1-lenses-rear');
    const side = shot(lensStage, view(mirrorBox, '+x'), 256, 'lod1-lens-mirror');
    const isLampRed = (r, g, b) => r > 200 && g < 90 && b < 90;
    const isAmber = (r, g, b) => r > 200 && g > 100 && g < 210 && b < 90;
    record('LOD1: the rain and endplate lenses glow red from behind, the mirror lights amber from the side (E21, E31)', count(rear, isLampRed) > 3 && count(side, isAmber) > 0 && count(rear, (r, g, b) => r + g + b > 30 && !isLampRed(r, g, b) && !isAmber(r, g, b)) < count(rear, isLampRed), 'red ' + count(rear, isLampRed) + ', amber ' + count(side, isAmber));
    // 4b. LOD0 lenses through the paint (W5-4): the same glow, unlit; dark lenses with uLightColour at 0 (what
    //     raceLife's level 0 would write), lit again from the rig's lens handle.
    const lens0Stage = stage(false);
    const lens0Car = car('lazur', { levels: [0], helmet: false, tyres: false });
    lens0Stage.add(lens0Car.root);
    const rearCamera0 = view(rearBox, 'rear');
    const sideCamera0 = view(mirrorBox, '+x');
    const rear0 = shot(lens0Stage, rearCamera0, 256, 'lod0-lenses-rear');
    const side0 = shot(lens0Stage, sideCamera0, 256, 'lod0-lens-mirror');
    const lensColours = CM.carMaterialState(lens0Car.materials.paint).uniforms.uLightColour.value;
    const fullColours = lensColours.slice();
    lensColours.fill(0);
    const rearDark = shot(lens0Stage, rearCamera0, 256);
    lensColours.set(fullColours);
    record('LOD0 lenses are paint (W5-4): red rain and endplate lenses from behind, amber mirror lights from the side, dark at uLightColour 0', count(rear0, isLampRed) > 3 && count(side0, isAmber) > 0 && count(rearDark, isLampRed) === 0, 'red ' + count(rear0, isLampRed) + ', amber ' + count(side0, isAmber) + ', red at 0 ' + count(rearDark, isLampRed));

    // 5. LOD2, the ghost, tier R and the helmet draw.
    const lit = (object, from, name) => {
        const scene = stage(true);
        scene.add(object);
        object.position.set(0, 0, 0);
        return count(shot(scene, view(template.bounds, from), 128, name), (r, g, b) => r + g + b > 30);
    };
    const lod2Only = car('pirin', { levels: [2], helmet: false });
    const lod2Pixels = lit(lod2Only.root, '+x', 'lod2-side');
    record('LOD2 rival body draws (one mesh, wheels baked)', lod2Pixels > 600, String(lod2Pixels));
    const ghostPixels = lit(ghost, '+x', 'ghost-side');
    record('the ghost hologram (LOD1 body + tyres) draws', ghostPixels > 300, String(ghostPixels));
    const rescueTop = shot((() => { const s = stage(true); s.add(rescue); rescue.position.set(0, 0, 0); return s; })(), view(template.bounds, 'top'), 128, 'rescue-top');
    record('tier R: the stock vertex-colour car draws with its livery red from above', count(rescueTop, isRed) > 300, String(count(rescueTop, isRed)));
    const helmetBox = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...template.padok.helmet.anchor), new THREE.Vector3(0.3, 0.3, 0.3));
    const helmetOnly = new THREE.Group();
    helmetOnly.add(CM.buildHelmet(template, 'padok'));
    const helmetTop = shot((() => { const s = stage(true); s.add(helmetOnly); return s; })(), view(helmetBox, 'top'), 128, 'helmet-top');
    const helmetFront = new THREE.Group();
    helmetFront.add(CM.buildHelmet(template, 'padok'));
    shot((() => { const s = stage(true); s.add(helmetFront); return s; })(), (() => { const c = view(helmetBox, 'rear'); c.position.z = helmetBox.getCenter(new THREE.Vector3()).z + 10; c.lookAt(helmetBox.getCenter(new THREE.Vector3())); return c; })(), 128, 'helmet-front');
    record('the helmet draws: the red crest down the navy shell from above', count(helmetTop, isRed) > 20 && count(helmetTop, (r, g, b) => b > r + 20) > 200, 'red ' + count(helmetTop, isRed));

    // 6. The GLSL decode equals the CPU decode (tier R) on screen. Ambient light at π and no env: both show
    //    albedo × AO (r180 adds no indirect specular without an env). Every LOD0 paint mesh of every
    //    palette, on one shared index without the metal triangles (flag 2: metalness 1 renders black
    //    without an env); marks and numbers off. Paint: the phone tier as shipped, and the desktop tier
    //    with its coat set to 0 (the coat's Fresnel would dim the paint). Tier R: the game's rescue
    //    material on rescueGeometry.
    const metalFlag = template.padok.finishFlags.metal;
    const decodeIndex = new Map();
    // Lenses (part 8: emission over a dark lens, not an albedo; the LOD0 lights mesh since W5-4) are left out too.
    for (const geometry of Object.values(template.geometries.lod0)) {
        if (geometry.userData.padokKind !== 'paint') continue;
        const data = geometry.getAttribute('aPadok');
        const source = geometry.index ? geometry.index.array : Uint32Array.from({ length: geometry.getAttribute('position').count }, (_, i) => i);
        const kept = [];
        for (let i = 0; i < source.length; i += 3) {
            let metal = false;
            for (let k = 0; k < 3; k++) {
                const vertex = source[i + k];
                if (Math.round(data.getComponent(vertex, 1) * 4) === metalFlag || Math.round(data.getComponent(vertex, 2) * 8) === template.padok.lights.lod1.partId) metal = true;
            }
            if (!metal) kept.push(source[i], source[i + 1], source[i + 2]);
        }
        if (kept.length === 0) continue;
        decodeIndex.set(geometry, new THREE.BufferAttribute(new Uint32Array(kept), 1));
    }
    const withIndex = (attributes, index) => {
        const geometry = new THREE.BufferGeometry();
        for (const [name, attribute] of Object.entries(attributes)) if (attribute) geometry.setAttribute(name, attribute);
        geometry.setIndex(index);
        return geometry;
    };
    const decodeRescue = CM.createRescueMaterial();
    const decodeRows = [];
    let decodeWorst = 0;
    // The last pair is the control: Padok's paint against Пирин's tier R must NOT match.
    const decodePairs = ['padok', ...template.padok.regions.rivals].flatMap((key) => [[key, key, true], [key, key, false]]);
    decodePairs.push(['padok', 'pirin', true]);
    for (const [paletteKey, rescueKey, lowPower] of decodePairs) {
        const control = paletteKey !== rescueKey;
        const materials = CM.createCarMaterials(template, { paletteKey, lowPower });
        materials.paint.clearcoat = 0;
        const paintScene = stage(true);
        const rescueScene = stage(true);
        const owned = [];
        for (const [geometry, index] of decodeIndex) {
            const paintGeometry = withIndex({ position: geometry.getAttribute('position'), normal: geometry.getAttribute('normal'), uv: geometry.getAttribute('uv'), aPadok: geometry.getAttribute('aPadok') }, index);
            const rescueSource = CM.rescueGeometry(template, geometry, rescueKey);
            const rescueGeometry = withIndex({ position: rescueSource.getAttribute('position'), normal: rescueSource.getAttribute('normal'), color: rescueSource.getAttribute('color') }, index);
            paintScene.add(new THREE.Mesh(paintGeometry, materials.paint));
            rescueScene.add(new THREE.Mesh(rescueGeometry, decodeRescue));
            owned.push(paintGeometry, rescueGeometry);
        }
        let covered = 0;
        let close = 0;
        for (const from of ['top', '+x']) {
            const camera = view(template.bounds, from);
            const name = lowPower && !control && from === '+x' ? 'decode-' + paletteKey : null;
            const a = shot(paintScene, camera, 160, name && name + '-paint');
            const b = shot(rescueScene, camera, 160, name && name + '-rescue');
            for (let i = 0; i < a.length; i += 4) {
                if (a[i] + a[i + 1] + a[i + 2] + b[i] + b[i + 1] + b[i + 2] < 12) continue;
                covered++;
                const diff = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
                if (!control) decodeWorst = Math.max(decodeWorst, diff);
                if (diff <= 3) close++;
            }
        }
        decodeRows.push({ paletteKey, tier: lowPower ? 'phone' : 'desktop', control, covered, share: close / Math.max(covered, 1) });
        for (const geometry of owned) geometry.dispose();
        for (const material of materials.all) material.dispose();
    }
    const decodeControl = decodeRows.find((row) => row.control);
    const decodeMatches = decodeRows.filter((row) => !row.control);
    const decodeFailures = decodeMatches.filter((row) => row.covered < 4000 || row.share < 0.995);
    record('the GLSL paint decode equals the CPU decode (tier R) on screen: >= 99.5% of the car pixels within 3/255, 6 palettes × phone and desktop, top and side', decodeFailures.length === 0, decodeMatches.map((row) => row.paletteKey + '/' + row.tier + ' ' + (row.share * 100).toFixed(2) + '% of ' + row.covered).join(', ') + '; worst ' + decodeWorst + '/255');
    record('the decode comparison is not vacuous: Padok paint against Пирин tier R matches on under half the pixels', decodeControl.covered >= 4000 && decodeControl.share < 0.5, (decodeControl.share * 100).toFixed(2) + '% of ' + decodeControl.covered);
    record('no GL error after the shots', gl.getError() === gl.NO_ERROR);
    renderer.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const payload = await gpuPayload();
const gpu = await runGpuHarness({
    name: 'own car',
    module: GPU_MODULE,
    minChecks: 12,
    memory: new Map([
        ['/car-payload.json', ['application/json', JSON.stringify(payload.header)]],
        ['/car-payload.bin', ['application/octet-stream', payload.blob]],
    ]),
    timeoutMs: 300_000,
});
if (gpu.passed) {
    checks += gpu.passed;
}
if (process.env.PADOK_OWN_CAR_SHOTS) {
    // Evidence only (scratch): the shots as PNGs, top row first.
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { encodePng } = await import('./lib/gpu-harness.mjs');
    mkdirSync(process.env.PADOK_OWN_CAR_SHOTS, { recursive: true });
    for (const [key, bytes] of Object.entries(gpu.attachments)) {
        const [size, name] = key.split(':');
        const side = Number(size);
        const flipped = Buffer.alloc(bytes.length);
        for (let y = 0; y < side; y++) {
            bytes.copy(flipped, (side - 1 - y) * side * 4, y * side * 4, (y + 1) * side * 4);
        }
        writeFileSync(`${process.env.PADOK_OWN_CAR_SHOTS}/${name}.png`, encodePng(side, side, flipped));
    }
}

console.log(`\nown car: ${checks} checks passed.`);

/**
 * The allocation probe's frame: the corner matrices of a steering, cambered,
 * heaving car (four wheels, the rig's pivot shape).
 *
 * @param {boolean} leak  Allocate one small object per call (the control)
 * @returns {Promise<(i: number) => void>}
 */
async function probeCornerFrame(leak) {
    const probeTemplate = await loadShippedCarTemplate();
    const paint = createCarMaterials(probeTemplate).paint;
    const corner = applyCornerPatch(paint);
    const body = new THREE.Group();
    const wheels = Object.values(probeTemplate.wheels).map((wheel) => {
        const steer = new THREE.Group();
        steer.position.set(wheel.hub[0], wheel.hub[1], wheel.hub[2]);
        const camber = new THREE.Group();
        camber.rotation.z = wheel.side * 0.04;
        steer.add(camber);
        return { key: wheel.key, axle: wheel.axle, side: wheel.side, steer, camber };
    });
    const sink = [];
    return (i) => {
        body.rotation.z = Math.sin(i * 0.01) * 0.02;
        body.position.y = Math.sin(i * 0.007) * 0.01;
        for (const wheel of wheels) {
            wheel.steer.rotation.y = wheel.axle === 'front' ? Math.sin(i * 0.013) * 0.4 : 0;
        }
        updateCornerMatrices(corner, body, wheels);
        if (leak) {
            sink[i & 1] = { i };
        }
    };
}
