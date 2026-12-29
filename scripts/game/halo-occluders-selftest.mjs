/**
 * The analytic halo and helmet sun occluders (haloOccluders.js, haloFit.js;
 * cockpit shadows spec S1, ultra-plan §4): the flat-tube data in both frames,
 * the CPU mirror (max-combine, penumbra law, flat sections against brute
 * force, self-reject, the early out, the helmet), edge width in pixels across
 * FOVs and outputs, shadow agreement with a ray cast of the real P26 halo
 * (padok-car.glb's halo and halo_pillar nodes; the packed score reproduced,
 * the pillar stripe's continuity, QA U2), allocation-free use, and the GLSL
 * chunk against the CPU mirror on the GPU; since U2 (U-SHADOW) the halo from
 * a car's descriptors (boot = the P26's own set, 7 full / 4 low pieces) and
 * the per-frame culling (never changes a receiver's result).
 *
 *   node scripts/game/halo-occluders-selftest.mjs [--gpu | --no-gpu] [--evidence DIR]
 *
 * GPU part: headless Chromium/SwiftShader (scripts/game/lib/gpu-harness.mjs);
 * --no-gpu skips it, --gpu fails when no browser is found. --evidence writes
 * the GLB-vs-tubes shadow maps (CPU) and the wheel-plane GPU/CPU maps as PNGs
 * into DIR.
 */

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DESIGN_EYE_BODY, DESIGN_EYE_OFFSET } from '../../resources/js/game/cockpitFraming.js';
import {
    HALO_MAX_FALLBACK,
    HALO_MAX_FULL,
    HALO_MAX_LOW,
    HALO_SUN_SPREAD,
    HALO_TUBES,
    HELMET_OCCLUDER,
    capsuleOcclusion,
    createHaloOccluderSet,
    cullHaloPieces,
    haloCapsules,
    haloSourceFor,
    haloVisibility,
    helmetDirection,
    helmetOcclusion,
    writeHaloCapsules,
} from '../../resources/js/game/haloOccluders.js';
import { HALO_RECEIVERS } from '../../resources/js/game/cockpitShadeProbe.js';
import { HALO_OCCLUSION_GLSL } from '../../resources/js/game/carLightPatch.js';
import {
    castHaloTruth,
    classifyHaloNodes,
    haloShadowAgreement,
    haloShadowReceivers,
    haloSunDirection,
} from '../../resources/js/game/haloFit.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { loadShippedCarTemplate } from './lib/car-template.mjs';
import { encodePng, runGpuHarness } from './lib/gpu-harness.mjs';

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const near = (actual, expected, message, eps = 1e-9) => assert.ok(Math.abs(actual - expected) <= eps, `${message}: ${actual} ≠ ${expected}`);
const args = process.argv.slice(2);
const evidenceAt = args.indexOf('--evidence');
const EVIDENCE = evidenceAt >= 0 ? args[evidenceAt + 1] : null;
const sunDirection = haloSunDirection;
const mm = (metres) => (metres * 1000).toFixed(1);

/** Receivers named by the spec (capsules.mjs), cockpit-group frame. */
const RECEIVERS = {
    wheelTop: [0, -0.006, -0.217],
    wheelCentre: [0, -0.034, -0.217],
    gloveRight: [0.08, -0.04, -0.217],
    gloveLeft: [-0.08, -0.04, -0.217],
    dash: [0, -0.08, -0.33],
    wallRight: [0.13, -0.03, -0.08],
    floor: [0, -0.3, -0.3],
};

/**
 * Floors of the dense sweep's agreement and of the real-halo checks, measured
 * once on the P26 (car wave 4: full 0.883 with 10 % missed, low 0.809, the
 * three-piece fallback 0.403): the packer's own sweep scores full 0.89 / low
 * 0.83, the dense one sees more grazing suns.
 * The fallback's floor only guards against a regression: no tier ships that
 * set (Game.js builds 'full' or 'low', never maxCount HALO_MAX_FALLBACK), and
 * on the P26 its three pieces leave out the pillar-hoop junction. Before a
 * tier uses it, rebuild it with the junction and score it against 'low'.
 */
const DENSE_FLOOR = Object.freeze({ full: 0.87, fullMiss: 0.12, low: 0.79, fallback: 0.38 });
/** GLB pillar-stripe rows the suns ahead put on the wheel plane, at least (876 on the P26). */
const STRIPE_ROWS = 800;
/** Wheel-plane samples the GLB's halo shades in the junction case, at least (192 on the P26). */
const JUNCTION_SHADED = 150;
/**
 * Share of them the tubes may leave lit: the hoop's chords leave its arcs by
 * up to 13 mm (extras.padok.halo.tubes.source), which a grazing sun from
 * behind draws out on the wheel.
 */
const JUNCTION_MISS = 0.15;

// ── Data and frames ──────────────────────────────────────────────────────

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (v) => Math.hypot(v[0], v[1], v[2]);

check(`piece lists: ${HALO_MAX_FULL} full (pillar ×2, junction, hoop ×4 per side), ${HALO_MAX_LOW} low, the first ${HALO_MAX_FALLBACK} of low = pillar + both front hoop pieces`, () => {
    assert.deepEqual(haloCapsules().map((capsule) => capsule.name), [
        'pillarUpper', 'pillarLower', 'junction', 'hoopFrontL', 'hoopFrontR', 'hoopSideL', 'hoopSideR', 'hoopRearL', 'hoopRearR', 'hoopLegL', 'hoopLegR',
    ]);
    assert.deepEqual(haloCapsules(HALO_TUBES, { detail: 'low' }).map((capsule) => capsule.name), ['pillar', 'hoopFrontL', 'hoopFrontR', 'junction', 'hoopSideL', 'hoopSideR']);
    assert.equal(createHaloOccluderSet().count, HALO_MAX_FULL);
    assert.equal(createHaloOccluderSet({ detail: 'low' }).count, HALO_MAX_LOW);
    assert.equal(createHaloOccluderSet({ detail: 'low', maxCount: HALO_MAX_FALLBACK }).count, HALO_MAX_FALLBACK);
});

check('pieces: centreline parts at x = 0, mirrored twins symmetric, flat sides ⟂ the axis, joints closed', () => {
    for (const set of [HALO_TUBES.full, HALO_TUBES.low]) {
        for (const piece of set) {
            if (!piece.mirror) {
                assert.equal(piece.a[0], 0, `${piece.name}.a on the centreline`);
                assert.equal(piece.b[0], 0, `${piece.name}.b on the centreline`);
            }
            const axis = sub(piece.b, piece.a);
            const half = length(piece.across);
            // Within 2°: the constants are rounded to 0.1 mm, a few % of the smallest half-widths.
            assert.ok(Math.abs(dot(axis, piece.across)) <= 0.035 * length(axis) * half + 1e-9, `${piece.name}: across ⟂ axis`);
            assert.ok(piece.radius > 0.008 && piece.radius < 0.025, `${piece.name}: r ${mm(piece.radius)} mm`);
        }
    }
    const byName = Object.fromEntries(HALO_TUBES.full.map((piece) => [piece.name, piece]));
    const same = (p, q, label) => assert.ok(length(sub(p, q)) < 1e-9, label);
    same(byName.pillarUpper.b, byName.pillarLower.a, 'pillar middle');
    same(byName.junction.b, byName.pillarUpper.a, 'pillar top');
    // The hoop's chords sit in the middle of their arcs (car errata E23), so
    // neighbours meet within a fraction of their radius, not at one point:
    // their union has no gap a shadow could show.
    const closed = (p, q, radius, label) => assert.ok(length(sub(p, q)) < 0.5 * radius, `${label}: ${mm(length(sub(p, q)))} mm apart (r ${mm(radius)})`);
    closed(byName.junction.a, byName.hoopFront.a, byName.hoopFront.radius, 'hoop apex');
    closed(byName.hoopFront.b, byName.hoopSide.a, byName.hoopSide.radius, 'hoop B');
    closed(byName.hoopSide.b, byName.hoopRear.a, byName.hoopRear.radius, 'hoop C');
    closed(byName.hoopRear.b, byName.hoopLeg.a, byName.hoopLeg.radius, 'hoop D');
    const capsules = haloCapsules();
    const left = capsules.find((capsule) => capsule.name === 'hoopSideL');
    const right = capsules.find((capsule) => capsule.name === 'hoopSideR');
    near(left.a[0], -right.a[0], 'twin x', 1e-12);
    near(left.across[0], -right.across[0], 'twin across x', 1e-12);
    near(left.across[2], right.across[2], 'twin across z', 1e-12);
    // Group frame: the pillar lies ahead of (−Z) the eye and climbs above it
    // (+Y), the hoop's rear legs behind it.
    assert.ok(capsules[1].b[2] < -0.4 && capsules[0].a[1] > 0.07, 'pillar ahead and above');
    assert.ok(capsules.find((capsule) => capsule.name === 'hoopLegL').b[2] > 0.15, 'legs behind the eye');
});

check('the helmet sits DESIGN_EYE_OFFSET below the eye for any car; the halo follows a moved design eye', () => {
    const set = createHaloOccluderSet();
    assert.deepEqual([...set.helmet.subarray(0, 3)].map((v) => +v.toFixed(6)), [DESIGN_EYE_OFFSET.x, -DESIGN_EYE_OFFSET.y, DESIGN_EYE_OFFSET.z]);
    near(set.helmet[3], HELMET_OCCLUDER.strength, 'strength', 0);
    const eye = { x: 0, y: DESIGN_EYE_BODY.y + 0.05, z: DESIGN_EYE_BODY.z - 0.02 };
    const movedSet = createHaloOccluderSet({ eye });
    // The review's repro: the helmet stayed at the old anchor (0, −0.062, 0.011).
    assert.deepEqual([...movedSet.helmet.subarray(0, 3)].map((v) => +v.toFixed(6)), [DESIGN_EYE_OFFSET.x, -DESIGN_EYE_OFFSET.y, DESIGN_EYE_OFFSET.z]);
    const moved = haloCapsules(HALO_TUBES, { eye });
    const base = haloCapsules();
    moved.forEach((capsule, i) => {
        near(capsule.a[1], base[i].a[1] - 0.05, `${capsule.name} y`, 1e-12);
        near(capsule.a[2], base[i].a[2] - 0.02, `${capsule.name} z`, 1e-12);
        assert.deepEqual(capsule.across, base[i].across, `${capsule.name} across is a direction`);
    });
});

check('uniform arrays: full-size for any program, vec4 packing (c.w = bounding radius), counts clamped to the arrays, zeros past the count', () => {
    // The GPU part binds these very arrays to HALO_MAX 6 and 3 programs.
    for (const set of [createHaloOccluderSet(), createHaloOccluderSet({ detail: 'low' }), createHaloOccluderSet({ detail: 'low', maxCount: HALO_MAX_FALLBACK })]) {
        assert.deepEqual([set.a.length, set.b.length, set.c.length], [4 * HALO_MAX_FULL, 4 * HALO_MAX_FULL, 4 * HALO_MAX_FULL]);
        assert.ok([set.a, set.b, set.c].every((array) => array.subarray(4 * set.count).every((v) => v === 0)), 'zeros past the count');
    }
    const capsules = haloCapsules();
    const small = new Float32Array(8);
    assert.equal(writeHaloCapsules(capsules, small, new Float32Array(8), new Float32Array(8), 10), 2);
    assert.deepEqual([...small.subarray(0, 4)], [...capsules[0].a, capsules[0].radius].map(Math.fround));
    const a = new Float32Array(4 * HALO_MAX_FULL);
    const b = new Float32Array(4 * HALO_MAX_FULL);
    const c = new Float32Array(4 * HALO_MAX_FULL);
    writeHaloCapsules(capsules, a, b, c);
    capsules.forEach((capsule, k) => {
        near(b[k * 4 + 3], capsule.strength, 'strength in b.w', 0);
        near(c[k * 4 + 3], 0.5 * length(sub(capsule.b, capsule.a)) + length(capsule.across) + capsule.radius, `${capsule.name} bound`, 1e-6);
        assert.deepEqual([...c.subarray(k * 4, k * 4 + 3)], capsule.across.map(Math.fround));
    });
    const direction = helmetDirection(sunDirection(35, 60), HELMET_OCCLUDER.radii, [0, 0, 0]);
    near(length(direction), 1, 'uHelmetDir is unit', 1e-12);
});

// ── The CPU mirror ───────────────────────────────────────────────────────

/** A one-piece set for isolated tests (helmet strength 0). */
function singlePiece(a, b, radius, across = [0, 0, 0], bound = null) {
    const set = createHaloOccluderSet();
    set.a.fill(0);
    set.b.fill(0);
    set.c.fill(0);
    set.a.set([...a, radius]);
    set.b.set([...b, 1]);
    set.c.set([...across, bound ?? 0.5 * length(sub(b, a)) + length(across) + radius]);
    set.count = 1;
    set.helmet[3] = 0;
    return set;
}

check('penumbra: 10–90 % width = 0.61·spread·t (±30 %), doubling with uPenumbra', () => {
    for (const [height, pen] of [[0.5, 1], [1, 1], [2, 1], [1, 2]]) {
        const l = [0, 1, 0];
        const set = singlePiece([-1, height, 0], [1, height, 0], 0.03);
        const profile = [];
        for (let z = 0; z <= 0.06; z += 0.00002) {
            profile.push([z, haloVisibility([0, 0, z], l, pen, set)]);
        }
        const at = (v) => profile.find(([, vis]) => vis >= v)[0];
        const width = at(0.9) - at(0.1);
        const expected = 0.61 * HALO_SUN_SPREAD * pen * height;
        assert.ok(Math.abs(width / expected - 1) < 0.3, `h ${height} pen ${pen}: ${mm(width)} mm vs ${mm(expected)} mm`);
    }
});

check('flat section: the shadow is 2·(half-width·|sin| + r) wide at every sun angle across the flat side', () => {
    const across = [0, 0, 0.03];
    const set = singlePiece([-1, 0, 0], [1, 0, 0], 0.01, across);
    for (const elevation of [90, 70, 45, 20, 5, 0]) {
        const e = (elevation * Math.PI) / 180;
        const l = [0, Math.sin(e), Math.cos(e)];
        const n = [0, Math.cos(e), -Math.sin(e)];
        const origin = [0, -0.5 * l[1], -0.5 * l[2]];
        const lit = [];
        for (let s = -0.08; s <= 0.08; s += 0.00005) {
            const p = [0, origin[1] + n[1] * s, origin[2] + n[2] * s];
            lit.push([s, haloVisibility(p, l, 1, set)]);
        }
        const dark = lit.filter(([, v]) => v < 0.5);
        const width = dark[dark.length - 1][0] - dark[0][0];
        const expected = 2 * (0.03 * Math.sin(e) + 0.01);
        assert.ok(Math.abs(width - expected) < 0.0005, `elevation ${elevation}°: ${mm(width)} mm vs ${mm(expected)} mm`);
    }
});

check('flat-tube distance: within 0.5 mm of brute force over the rectangle, edge-on and oblique suns included', () => {
    let seed = 11;
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    let tested = 0;
    for (let trial = 0; trial < 600; trial++) {
        const a = [random() * 0.2 - 0.1, 0.3 + random() * 0.1, random() * 0.2 - 0.1];
        const b = [a[0] + random() * 0.3 - 0.15, a[1] + random() * 0.1 - 0.05, a[2] + random() * 0.3 - 0.15];
        const axis = sub(b, a);
        const helper = Math.abs(axis[1]) < 0.9 * length(axis) ? [0, 1, 0] : [1, 0, 0];
        let across = [axis[1] * helper[2] - axis[2] * helper[1], axis[2] * helper[0] - axis[0] * helper[2], axis[0] * helper[1] - axis[1] * helper[0]];
        across = across.map((v) => (v / length(across)) * (0.005 + random() * 0.05));
        const radius = 0.005 + random() * 0.02;
        let l;
        if (trial % 4 === 0) {
            // Edge-on: the sun in the plane of the flat side.
            const mix = random();
            l = [0, 1, 2].map((k) => axis[k] / length(axis) * mix + across[k] / length(across) * (1 - mix));
        } else {
            const e = 0.2 + random() * 1.3;
            const az = random() * 6.28;
            l = [Math.sin(az) * Math.cos(e), Math.sin(e), -Math.cos(az) * Math.cos(e)];
        }
        l = l.map((v) => v / length(l));
        const p = [0, 1, 2].map((k) => 0.5 * (a[k] + b[k]) - l[k] * (0.2 + random() * 0.4) + (random() - 0.5) * 0.12);
        // Brute force: 801 lines across the rectangle, each an exact segment
        // distance to the sun line (the rectangle sampled every ≤ 0.14 mm across).
        const flatten = (v) => {
            const along = dot(v, l);
            return [v[0] - l[0] * along, v[1] - l[1] * along, v[2] - l[2] * along];
        };
        const U = flatten(axis);
        let best = Infinity;
        for (let j = 0; j <= 800; j++) {
            const start = flatten([0, 1, 2].map((k) => a[k] + across[k] * (j / 400 - 1) - p[k]));
            const s = Math.min(Math.max(-dot(start, U) / Math.max(dot(U, U), 1e-12), 0), 1);
            best = Math.min(best, length([start[0] + U[0] * s, start[1] + U[1] * s, start[2] + U[2] * s]));
        }
        const set = singlePiece(a, b, radius, across);
        const occlusion = capsuleOcclusion(p, l, set.a, set.b, set.c, 0, HALO_SUN_SPREAD, 0);
        // pen 0: the edge is 1.6 mm wide, so occlusion > ½ exactly when d < r;
        // the closest-point search may be up to 0.5 mm long, never short.
        if (best < radius - 0.0006 || best > radius + 0.0002) {
            tested++;
            assert.equal(occlusion > 0.5, best < radius, `trial ${trial}: brute ${mm(best)} mm, r ${mm(radius)} mm, occlusion ${occlusion}`);
        }
    }
    assert.ok(tested > 500, `only ${tested} decisive trials`);
});

check('the early out never changes a result (bounding sphere vs none, 20k random samples)', () => {
    const set = createHaloOccluderSet();
    const open = createHaloOccluderSet();
    for (let k = 0; k < open.count; k++) {
        open.c[k * 4 + 3] = 100;
    }
    let seed = 5;
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    let rejected = 0;
    for (let i = 0; i < 20000; i++) {
        const p = [-0.35 + 0.7 * random(), -0.3 + 0.45 * random(), -1.0 + 1.4 * random()];
        const e = 0.05 + 1.4 * random();
        const az = random() * 6.283;
        const l = [Math.sin(az) * Math.cos(e), Math.sin(e), -Math.cos(az) * Math.cos(e)];
        const pen = random() < 0.2 ? 2 : 1;
        for (let k = 0; k < set.count; k++) {
            const fast = capsuleOcclusion(p, l, set.a, set.b, set.c, pen, set.sunSpread, k);
            const full = capsuleOcclusion(p, l, open.a, open.b, open.c, pen, open.sunSpread, k);
            assert.equal(fast, full, `sample ${i} piece ${k}`);
            rejected += fast === 0 ? 1 : 0;
        }
    }
    assert.ok(rejected > 150000, `the early out rejects most piece tests (${rejected})`);
});

check('max-combine, not product: two pieces\' penumbrae at a joint give 0.5 each, and the union stays 0.5', () => {
    const a = [-0.1, 0.2, 0];
    const b = [0, 0.2, 0];
    const c = [0.08, 0.2, -0.06];
    const radius = 0.02;
    const set = createHaloOccluderSet();
    set.a.fill(0);
    set.b.fill(0);
    set.c.fill(0);
    writeHaloCapsules([
        { a, b, radius, across: [0, 0, 0], strength: 1 },
        { a: b, b: c, radius, across: [0, 0, 0], strength: 1 },
    ], set.a, set.b, set.c, 2);
    set.count = 2;
    set.helmet[3] = 0;
    const l = [0, 1, 0];
    // Straight below the joint, one radius out along the outer bisector: the joint is each segment's nearest point.
    const bisector = [-(-1 + 0.8), 0, -(0 - 0.6)].map((v, k, all) => v / Math.hypot(...all));
    const p = [b[0] + bisector[0] * radius, 0, b[2] + bisector[2] * radius];
    const first = capsuleOcclusion(p, l, set.a, set.b, set.c, 1, set.sunSpread, 0);
    const second = capsuleOcclusion(p, l, set.a, set.b, set.c, 1, set.sunSpread, 1);
    near(first, 0.5, 'first', 0.02);
    near(second, 0.5, 'second', 0.02);
    near(haloVisibility(p, l, 1, set), 1 - Math.max(first, second), 'union = max', 1e-12);
    assert.ok(haloVisibility(p, l, 1, set) - (1 - first) * (1 - second) > 0.2, 'a product would darken the joint to 0.25');
    // And the real set is a max over its pieces everywhere.
    const full = createHaloOccluderSet();
    for (const [e, az] of [[20, 0], [45, 150], [60, -90]]) {
        const sun = sunDirection(e, az);
        for (let x = -0.2; x <= 0.2; x += 0.02) {
            const q = [x, -0.05, -0.217];
            let occlusion = helmetOcclusion(q, sun, full.helmet, full.helmetRadii, 1);
            for (let k = 0; k < full.count; k++) {
                occlusion = Math.max(occlusion, capsuleOcclusion(q, sun, full.a, full.b, full.c, 1, full.sunSpread, k));
            }
            near(haloVisibility(q, sun, 1, full), 1 - occlusion, 'set = max', 1e-12);
        }
    }
});

check('no self-shadow: a receiver on or against a piece (t < 2r) is lit by it, round or flat', () => {
    const round = singlePiece([-1, 0, 0], [1, 0, 0], 0.03);
    assert.equal(haloVisibility([0, -0.031, 0], [0, 1, 0], 1, round), 1, 'just under the tube');
    assert.equal(haloVisibility([0, -0.059, 0], [0, 1, 0], 1, round), 1, 't < 2r');
    assert.ok(haloVisibility([0, -0.2, 0], [0, 1, 0], 1, round) < 1e-9, 'well below: shadowed');
    assert.equal(haloVisibility([0, 0.2, 0], [0, 1, 0], 1, round), 1, 'sun side: lit');
    const flat = singlePiece([-1, 0, 0], [1, 0, 0], 0.01, [0, 0, 0.04]);
    for (const z of [-0.04, 0, 0.035]) {
        assert.equal(haloVisibility([0, 0.0101, z], [0, 1, 0], 1, flat), 1, `on the flat top at z ${z}`);
        assert.equal(haloVisibility([0, -0.0101, z], [0, 1, 0], 1, flat), 1, `against the underside at z ${z}`);
        assert.ok(haloVisibility([0, -0.2, z], [0, 1, 0], 1, flat) < 1e-9, `below at z ${z}`);
    }
});

check('helmet: shades what lies sunward-behind it, never itself or anything towards the sun', () => {
    const set = createHaloOccluderSet();
    set.count = 0;
    const [cx, cy, cz] = set.helmet;
    assert.ok(haloVisibility([cx, cy - 0.3, cz], [0, 1, 0], 1, set) < 1e-9, 'under the helmet, sun overhead');
    assert.equal(haloVisibility([cx, cy, cz], [0, 1, 0], 1, set), 1, 'inside');
    assert.equal(haloVisibility([cx, cy + 0.3, cz], [0, 1, 0], 1, set), 1, 'above it');
    assert.equal(haloVisibility([cx + 0.4, cy - 0.3, cz], [0, 1, 0], 1, set), 1, 'beside its shadow');
});

check('spec receivers: the pillar stripe lies on the wheel top with the sun ahead; the helmet shades the floor from behind', () => {
    const ahead = sunDirection(20, 0);
    assert.ok(haloVisibility(RECEIVERS.wheelTop, ahead, 1) < 0.05, 'wheel top in the pillar shadow');
    assert.equal(haloVisibility([0.05, -0.006, -0.217], ahead, 1), 1, 'beside the stripe');
    const behind = sunDirection(50, 180);
    assert.ok(haloVisibility(RECEIVERS.floor, behind, 1) < 0.5, 'floor behind the helmet');
    assert.equal(haloVisibility(RECEIVERS.dash, sunDirection(70, 90), 1), 1, 'dash in the open');
});

const FOVS = [70, 75, 90, 105];
const OUTPUTS = [[1920, 1080], [2560, 1080], [1440, 1080], [812, 375]];
check(`pillar edge on the wheel stays wider than a pixel at FOV ${FOVS.join('/')} × ${OUTPUTS.length} outputs (no shimmer)`, () => {
    const l = sunDirection(20, 0);
    const profile = [];
    for (let x = 0; x <= 0.05; x += 0.00001) {
        profile.push([x, haloVisibility([x, -0.006, -0.217], l, 1)]);
    }
    const at = (v) => profile.find(([, vis]) => vis >= v)[0];
    const edge = at(0.9) - at(0.1);
    const distance = length(RECEIVERS.wheelTop);
    let narrowest = Infinity;
    for (const fov of FOVS) {
        for (const [width] of OUTPUTS) {
            const pixel = distance / ((width / 2) / Math.tan((fov * Math.PI) / 360));
            narrowest = Math.min(narrowest, edge / pixel);
        }
    }
    assert.ok(narrowest >= 1, `edge ${mm(edge)} mm is ${narrowest.toFixed(2)} px at the widest FOV on the phone`);
    console.log(`  (edge ${mm(edge)} mm; narrowest ${narrowest.toFixed(2)} px)`);
});

check('the GLSL chunk: include guard, HALO_MAX default, flat-tube uniforms, max-combine, no uPenumbra/uGroupFromView declarations', () => {
    assert.match(HALO_OCCLUSION_GLSL, /#ifndef PADOK_HALO_OCCLUSION/);
    assert.match(HALO_OCCLUSION_GLSL, new RegExp(`#define HALO_MAX ${HALO_MAX_FULL}`));
    assert.match(HALO_OCCLUSION_GLSL, /occ = max\( occ, cockpitCapsuleOcclusion/);
    assert.doesNotMatch(HALO_OCCLUSION_GLSL, /\*=\s*1\.0\s*-\s*occ/);
    assert.doesNotMatch(HALO_OCCLUSION_GLSL, /uniform\s+\w+\s+(uPenumbra|uGroupFromView)\b/);
    for (const name of ['uHaloA', 'uHaloB', 'uHaloC', 'uHaloCount', 'uHelmet', 'uHelmetRadii', 'uHelmetDir', 'uSunDirGroup', 'uSunShare', 'uSunSpread']) {
        assert.match(HALO_OCCLUSION_GLSL, new RegExp(`uniform \\w+ ${name}\\b`), name);
    }
});

// ── The real P26 (padok-car.glb) ─────────────────────────────────────────

const template = await loadShippedCarTemplate();
const classes = classifyHaloNodes(template);
const allTriangles = (() => {
    const out = new Float64Array(classes.pillar.length + classes.hoop.length);
    let o = 0;
    for (const source of [classes.pillar, classes.hoop]) {
        for (let i = 0; i < source.length; i += 3) {
            out[o++] = DESIGN_EYE_BODY.x - source[i];
            out[o++] = source[i + 1] - DESIGN_EYE_BODY.y;
            out[o++] = DESIGN_EYE_BODY.z - source[i + 2];
        }
    }
    return out;
})();
const packedFit = template.padok.halo.fit;

check(`the halo by node: ${classes.pillar.length / 9} halo_pillar and ${classes.hoop.length / 9} halo triangles (as the packer scored them)`, () => {
    assert.equal(classes.pillar.length / 9, packedFit.pillarTriangles, 'halo_pillar is the packer\'s pillar');
    assert.equal(classes.hoop.length / 9, packedFit.hoopTriangles, 'halo is the packer\'s hoop');
    assert.equal(classifyHaloNodes(null), null);
    assert.equal(classifyHaloNodes({ geometries: { lod0: { halo: template.geometries.lod0.halo } } }), null, 'both nodes or nothing');
});

check('the shipped tubes are the GLB\'s own: HALO_TUBES = extras.padok.halo.tubes, the helmet = extras.eye', () => {
    for (const set of ['full', 'low']) {
        assert.equal(HALO_TUBES[set].length, template.padok.halo.tubes[set].length, `${set}: as many pieces`);
        HALO_TUBES[set].forEach((piece, i) => {
            const packed = template.padok.halo.tubes[set][i];
            assert.equal(piece.name, packed.name);
            assert.deepEqual([...piece.a, ...piece.b, piece.radius, ...piece.across, piece.mirror], [...packed.a, ...packed.b, packed.radius, ...packed.across, packed.mirror],
                `${set}.${piece.name}`);
        });
    }
    assert.deepEqual([...HELMET_OCCLUDER.centre], [...template.padok.eye.helmetAnchor]);
    assert.deepEqual([...HELMET_OCCLUDER.radii], [...template.padok.eye.helmetRadii]);
});

check(`the packed score is reproducible: haloShadowAgreement on the shipped GLB gives extras.padok.halo.fit (full ${packedFit.full.iou}, low ${packedFit.low.iou}) ± 0.005`, () => {
    const full = haloShadowAgreement(HALO_TUBES, classes, { eye: DESIGN_EYE_BODY });
    const low = haloShadowAgreement(HALO_TUBES, classes, { eye: DESIGN_EYE_BODY, detail: 'low', truth: full.truth });
    assert.ok(Math.abs(full.iou - packedFit.full.iou) <= 0.005, `full ${full.iou.toFixed(4)} vs ${packedFit.full.iou}`);
    assert.ok(Math.abs(low.iou - packedFit.low.iou) <= 0.005, `low ${low.iou.toFixed(4)} vs ${packedFit.low.iou}`);
    assert.ok(full.iou >= 0.88 && low.iou >= 0.82, `full ${full.iou.toFixed(4)} ≥ 0.88, low ${low.iou.toFixed(4)} ≥ 0.82`);
    console.log(`  (default sweep: full IoU ${full.iou.toFixed(4)}, low ${low.iou.toFixed(4)}; packed ${packedFit.full.iou} / ${packedFit.low.iou})`);
});

/** The dense sweep: 1 × 0.5 cm on the wheel, 2 cm on the coaming, 72 suns. */
const DENSE_GRID = { wheel: [41, 45], coaming: [41, 66] };
const DENSE_RECEIVERS = haloShadowReceivers(DENSE_GRID);
const DENSE_SUNS = [10, 20, 35, 45, 56, 70].flatMap((elevation) => Array.from({ length: 12 }, (_, i) => [elevation, -180 + 30 * i]));
const WHEEL_COUNT = DENSE_GRID.wheel[0] * DENSE_GRID.wheel[1];

check('the bucketed truth equals a Möller–Trumbore ray cast of every halo triangle (6 suns, wheel plane)', () => {
    const wheel = DENSE_RECEIVERS.subarray(0, WHEEL_COUNT * 3);
    let differ = 0;
    let shaded = 0;
    for (const [e, az] of [[10, 0], [20, 30], [35, -90], [54, -120], [45, 180], [70, 60]]) {
        const l = sunDirection(e, az);
        const fast = castHaloTruth(allTriangles, wheel, l, new Uint8Array(WHEEL_COUNT));
        for (let i = 0; i < WHEEL_COUNT; i++) {
            const slow = rayHitsAny(allTriangles, [wheel[i * 3], wheel[i * 3 + 1], wheel[i * 3 + 2]], l);
            differ += slow !== (fast[i] === 1) ? 1 : 0;
            shaded += slow ? 1 : 0;
        }
    }
    assert.ok(shaded > 500 && differ <= 2, `${differ} of ${6 * WHEEL_COUNT} samples differ (${shaded} shaded)`);
});

const agreement = (tubes, options = {}) => haloShadowAgreement(tubes, classes, { receivers: DENSE_RECEIVERS, suns: DENSE_SUNS, truth: denseTruth, ...options });
let denseTruth = null;
denseTruth = haloShadowAgreement(HALO_TUBES, classes, { receivers: DENSE_RECEIVERS, suns: DENSE_SUNS }).truth;
/**
 * The same pieces as round tubes (across = 0): what the flat cores buy, the
 * reference every agreement number is compared with.
 */
const ROUND = (() => {
    const round = (list) => list.map((piece) => ({ ...piece, across: [0, 0, 0] }));
    return { full: round(HALO_TUBES.full), low: round(HALO_TUBES.low) };
})();
const scores = {
    full: agreement(HALO_TUBES),
    low: agreement(HALO_TUBES, { detail: 'low' }),
    fallback: agreement(HALO_TUBES, { detail: 'low', maxCount: HALO_MAX_FALLBACK }),
    round: agreement(ROUND),
    roundLow: agreement(ROUND, { detail: 'low' }),
};
const describe = (score) => `IoU ${score.iou.toFixed(3)}, misses ${(100 * score.miss).toFixed(0)} %`;

check(`shadow agreement with the GLB (72 suns, ${DENSE_RECEIVERS.length / 3} receivers): full ${describe(scores.full)}; low ${describe(scores.low)}; fallback ${describe(scores.fallback)}`, () => {
    assert.ok(scores.full.iou >= DENSE_FLOOR.full && scores.full.miss <= DENSE_FLOOR.fullMiss, `full: ${describe(scores.full)}`);
    assert.ok(scores.low.iou >= DENSE_FLOOR.low, `low: ${describe(scores.low)}`);
    assert.ok(scores.fallback.iou >= DENSE_FLOOR.fallback, `fallback: ${describe(scores.fallback)}`);
    // The pillar's flat core earns its place: round twins of the same pieces shade worse.
    assert.ok(scores.full.iou > scores.round.iou && scores.low.iou > scores.roundLow.iou, `round twins: ${describe(scores.round)} / ${describe(scores.roundLow)}`);
    console.log(`  (round twins of the same pieces: full ${describe(scores.round)}; low ${describe(scores.roundLow)})`);
});

/** Model shadow (visibility < ½, helmet off) at the dense receivers for one sun. */
function modelShadow(tubes, detail, l, from, count) {
    const set = createHaloOccluderSet({ tubes, detail });
    set.helmet[3] = 0;
    const out = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
        const k = (from + i) * 3;
        out[i] = haloVisibility([DENSE_RECEIVERS[k], DENSE_RECEIVERS[k + 1], DENSE_RECEIVERS[k + 2]], l, 1, set) < 0.5 ? 1 : 0;
    }
    return out;
}

check('QA U2: the pillar stripe on the wheel is continuous wherever the GLB\'s is (suns ahead, every tier\'s set)', () => {
    const [nu, nv] = DENSE_GRID.wheel;
    const worst = {};
    for (const detail of ['full', 'low']) {
        let rows = 0;
        let covered = 0;
        for (const elevation of [10, 20, 35, 45]) {
            for (const azimuth of [-30, -15, 0, 15, 30]) {
                const l = sunDirection(elevation, azimuth);
                const wheel = DENSE_RECEIVERS.subarray(0, WHEEL_COUNT * 3);
                const truth = castHaloTruth(allTriangles, wheel, l, new Uint8Array(WHEEL_COUNT));
                const model = modelShadow(HALO_TUBES, detail, l, 0, WHEEL_COUNT);
                // Receiver (i, j) is index i·nv + j. With the sun ahead only the pillar
                // (the part of it ahead of the wheel) reaches this plane, so a row's
                // shadow is the stripe: the tubes must shade within 1.5 cm of it.
                for (let j = 0; j < nv; j++) {
                    let real = false;
                    let matched = false;
                    for (let i = 0; i < nu && !matched; i++) {
                        if (!truth[i * nv + j]) {
                            continue;
                        }
                        real = true;
                        for (let n = Math.max(i - 1, 0); n <= Math.min(i + 1, nu - 1); n++) {
                            matched = matched || model[n * nv + j] === 1;
                        }
                    }
                    rows += real ? 1 : 0;
                    covered += matched ? 1 : 0;
                }
            }
        }
        worst[detail] = covered / rows;
        worst[`${detail}Rows`] = rows;
        assert.ok(rows > STRIPE_ROWS && covered / rows >= 0.97, `${detail}: the stripe covers ${covered} of ${rows} GLB stripe rows`);
    }
    console.log(`  (stripe rows covered: full ${(100 * worst.full).toFixed(1)} % of ${worst.fullRows}, low ${(100 * worst.low).toFixed(1)} % of ${worst.lowRows})`);
});

check('the junction case (sun 54° high, 120° left-behind): the tubes leave little of the GLB\'s shadow on the wheel lit', () => {
    const l = sunDirection(54, -120);
    const truth = castHaloTruth(allTriangles, DENSE_RECEIVERS.subarray(0, WHEEL_COUNT * 3), l, new Uint8Array(WHEEL_COUNT));
    const count = (model) => {
        let shaded = 0;
        let missed = 0;
        for (let i = 0; i < WHEEL_COUNT; i++) {
            shaded += truth[i];
            missed += truth[i] && !model[i] ? 1 : 0;
        }
        return [missed, shaded];
    };
    const [flatMissed, shaded] = count(modelShadow(HALO_TUBES, 'full', l, 0, WHEEL_COUNT));
    const [roundMissed] = count(modelShadow(ROUND, 'full', l, 0, WHEEL_COUNT));
    assert.ok(shaded > JUNCTION_SHADED && flatMissed / shaded < JUNCTION_MISS, `the tubes leave ${flatMissed} of ${shaded} lit`);
    console.log(`  (lit where the GLB shades: tubes ${flatMissed}, round twins ${roundMissed}, of ${shaded})`);
});

// ── The car's descriptors and per-frame culling (ultra U2, U-SHADOW) ──

check('haloSourceFor: no descriptors give the boot set (the P26\'s own); a descriptor set of 7 full / 4 low pieces and its own helmet is used as given', () => {
    const boot = haloSourceFor(null);
    assert.equal(boot.tubes, HALO_TUBES);
    assert.deepEqual(boot.origin, { tubes: 'boot', helmet: 'boot' });
    const today = createHaloOccluderSet();
    const viaSource = createHaloOccluderSet({ ...boot });
    assert.deepEqual([...viaSource.a], [...today.a]);
    assert.deepEqual([...viaSource.helmet], [...today.helmet]);
    // The P26 descriptors (carDescriptors padokDescriptors): extras.halo.tubes and extras.eye.
    const padok = {
        eye: { design: [...template.padok.eye.design] },
        halo: {
            tubes: template.padok.halo.tubes,
            helmet: { anchor: [...template.padok.eye.helmetAnchor], radii: [...template.padok.eye.helmetRadii], eyeOffset: [...template.padok.eye.designEyeOffset] },
        },
    };
    const fromDescriptors = createHaloOccluderSet({ ...haloSourceFor(padok) });
    assert.deepEqual(haloSourceFor(padok).origin, { tubes: 'descriptors', helmet: 'descriptors' });
    assert.deepEqual([...fromDescriptors.a], [...today.a], 'the P26 via descriptors = the boot set');
    assert.ok([...fromDescriptors.helmet].every((v, i) => Math.abs(v - today.helmet[i]) < 1e-6));
    // A moved car: the same topology 3 cm up and 2 cm forward with its eye, a bigger helmet.
    const shift = ([x, y, z]) => [x, y + 0.03, z + 0.02];
    const move = (list) => list.map((p) => ({ ...p, a: shift(p.a), b: shift(p.b), across: [...p.across] }));
    const moved = {
        eye: { design: shift([DESIGN_EYE_BODY.x, DESIGN_EYE_BODY.y, DESIGN_EYE_BODY.z]) },
        halo: { tubes: { full: move(HALO_TUBES.full), low: move(HALO_TUBES.low) }, helmet: { radii: [0.14, 0.151, 0.147], eyeOffset: [0, 0.012, 0.031] } },
    };
    assert.equal(moved.halo.tubes.full.length, 7);
    assert.equal(moved.halo.tubes.low.length, 4);
    const source = haloSourceFor(moved);
    assert.deepEqual(source.origin, { tubes: 'descriptors', helmet: 'descriptors' });
    const full = createHaloOccluderSet({ ...source });
    const low = createHaloOccluderSet({ ...source, detail: 'low' });
    assert.equal(full.count, HALO_MAX_FULL);
    assert.equal(low.count, HALO_MAX_LOW);
    assert.deepEqual([...full.helmetRadii].map((v) => +v.toFixed(4)), [0.14, 0.151, 0.147]);
    // Group frame: moved with the design eye, the pieces keep their eye-relative place.
    near(full.a[1] - today.a[1], 0, 'y relative to the eye (both moved 3 cm)', 1e-6);
    near(full.a[2] - today.a[2], 0, 'z relative to the eye (both moved 2 cm)', 1e-6);
    // Invalid parts fall back one by one.
    const broken = haloSourceFor({ halo: { tubes: { full: [{ a: [0, 1], b: [0, 1, 1], radius: 0.01 }] }, helmet: { radii: [0.14, 0.15, 0.15], eyeOffset: [0, 0.01, 0.03] } } });
    assert.deepEqual(broken.origin, { tubes: 'boot', helmet: 'descriptors' });
    const tooMany = haloSourceFor({ halo: { tubes: { full: new Array(12).fill(HALO_TUBES.full[0]) } } });
    assert.equal(tooMany.origin.tubes, 'boot', 'more pieces than HALO_MAX_FULL: the boot set');
});

check('culling: a receiver in the cockpit slab, the bodywork box or a far box sees exactly what the whole set gives it (6 000 random suns and points)', () => {
    const set = createHaloOccluderSet();
    const a = new Float32Array(4 * HALO_MAX_FULL);
    const b = new Float32Array(4 * HALO_MAX_FULL);
    const c = new Float32Array(4 * HALO_MAX_FULL);
    let seed = 3;
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const kept = {};
    // The game's two receivers, and a box over the front wing (2-3 m ahead,
    // at the wing's height) that the halo shades only under a few suns: the
    // cull must drop pieces there, or the equality would prove nothing.
    const receivers = { ...HALO_RECEIVERS, frontWing: [-0.9, -0.62, -3.0, 0.9, -0.45, -2.0] };
    for (const [name, box] of Object.entries(receivers)) {
        let culledAway = 0;
        for (let i = 0; i < 2000; i++) {
            const e = 5 + random() * 80;
            const az = random() * 360 - 180;
            const l = sunDirection(e, az);
            const pen = random() < 0.2 ? 3 : 1;
            const count = cullHaloPieces(set, l, box, pen, a, b, c);
            culledAway += set.count - count;
            const culled = { ...set, a, b, c, count };
            const p = [0, 1, 2].map((k) => box[k] + random() * (box[k + 3] - box[k]));
            assert.equal(haloVisibility(p, l, pen, culled), haloVisibility(p, l, pen, set), `${name} sun ${e.toFixed(0)}/${az.toFixed(0)}`);
        }
        kept[name] = set.count - culledAway / 2000;
    }
    // The P26 halo spans the whole opening and its legs reach past the
    // bodywork box's rear: the game's receivers keep every piece (a readout;
    // the cull is conservative, and what it must never do is change a
    // result, above). The far box proves the cull still drops pieces.
    assert.ok(kept.frontWing <= HALO_MAX_FULL / 2, `the cull keeps ${kept.frontWing.toFixed(2)} of ${HALO_MAX_FULL} pieces for the front wing`);
    console.log(`  pieces kept on average (of ${HALO_MAX_FULL}): cockpit ${kept.cockpit.toFixed(2)}, body ${kept.body.toFixed(2)}, front wing ${kept.frontWing.toFixed(2)}`);
});

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    // One 16 B boxed return from haloVisibility is tolerated (a caller that
    // does not inline it); its internals pass doubles through a scratch array.
    check(`per-frame use allocates no objects on TurboFan (median ${clean.toFixed(2)} B/call; the leak control adds ${(leak - clean).toFixed(0)})`, () => {
        assert.ok(leak - clean >= 24, `the probe sees one small object per call (${(leak - clean).toFixed(1)} B)`);
        assert.ok(clean < 20, `halo mirror and packing allocate ${clean.toFixed(1)} B/call`);
    });
}

if (EVIDENCE) {
    writeAgreementEvidence(EVIDENCE);
}

// ── GPU: the GLSL chunk against the CPU mirror ───────────────────────────

const MAP_W = 256;
const MAP_H = 128;
/** Wheel plane (cockpit-group z of the physical wheel), for the evidence maps. */
const MAP = { x0: -0.2, x1: 0.2, y0: -0.16, y1: 0.06, z: -0.217 };
const MAP_SUNS = [['ahead-20', 20, 0], ['left-45', 45, -40], ['behind-45', 45, 180], ['junction-54', 54, -120]];

const GPU_MODULE = `
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { record, finish, fail, attach } from '/padok-harness.js';
import { HALO_MAX_FULL, HALO_MAX_LOW, HALO_MAX_FALLBACK, HALO_TUBES, createHaloOccluderSet, haloCapsules, haloVisibility, helmetDirection } from '/game/haloOccluders.js';
import { HALO_OCCLUSION_GLSL } from '/game/carLightPatch.js';

const sunDirection = ${sunDirection.toString()};
try {
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false });
    renderer.setPixelRatio(1);
    const N = 2048;
    const SUNS = [[10, 0], [20, 0], [20, 30], [35, -60], [35, 90], [50, 0], [50, 150], [54, -120], [60, -120], [70, 45], [80, 0], [25, -20], [15, 170], [45, 180]];
    // Receivers in and around the cockpit (group frame), the spec's named ones first.
    let seed = 7;
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const receivers = new Float32Array(N * 4);
    const named = [[0, -0.006, -0.217], [0, -0.034, -0.217], [0.08, -0.04, -0.217], [-0.08, -0.04, -0.217], [0, -0.08, -0.33], [0.13, -0.03, -0.08], [0, -0.3, -0.3]];
    // No receivers inside the halo or against it (within 2.5 r of a core):
    // no surface is drawn there, and the t ≥ 2r self-reject is a hard step
    // that float32 and float64 may place a hair apart.
    const pieces = [...haloCapsules(), ...haloCapsules(HALO_TUBES, { detail: 'low' })];
    const againstHalo = (p) => pieces.some(({ a, b, across, radius }) => {
        const ba = [0, 1, 2].map((k) => b[k] - a[k]);
        const pa = [0, 1, 2].map((k) => p[k] - a[k]);
        const dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
        const s = Math.min(Math.max(dot(pa, ba) / dot(ba, ba), 0), 1);
        const cc = dot(across, across);
        const u = cc > 0 ? Math.min(Math.max(dot(pa, across) / cc, -1), 1) : 0;
        return Math.hypot(...[0, 1, 2].map((k) => pa[k] - ba[k] * s - across[k] * u)) < 2.5 * radius;
    });
    for (let i = 0; i < N; i++) {
        let p = named[i];
        while (!p || (i >= named.length && againstHalo(p))) {
            p = i % 2 === 0 ? [-0.2 + 0.4 * random(), -0.16 + 0.22 * random(), -0.217]
                : [-0.3 + 0.6 * random(), -0.3 + 0.36 * random(), -0.9 + 1.2 * random()];
        }
        receivers.set([...p, i % 5 === 0 ? 2 : 1], i * 4);
    }
    const receiverTexture = new THREE.DataTexture(receivers, N, 1, THREE.RGBAFormat, THREE.FloatType);
    receiverTexture.minFilter = THREE.NearestFilter;
    receiverTexture.magFilter = THREE.NearestFilter;
    receiverTexture.needsUpdate = true;

    const makeMaterial = (haloMax, set, body) => new THREE.ShaderMaterial({
        defines: { HALO_MAX: haloMax },
        uniforms: {
            tReceivers: { value: receiverTexture },
            uHaloA: { value: set.a },
            uHaloB: { value: set.b },
            uHaloC: { value: set.c },
            uHaloCount: { value: set.count },
            uHelmet: { value: new THREE.Vector4().fromArray(set.helmet) },
            uHelmetRadii: { value: new THREE.Vector3().fromArray(set.helmetRadii) },
            uHelmetDir: { value: new THREE.Vector3() },
            uSunDirGroup: { value: new THREE.Vector3() },
            uSunShare: { value: 1 },
            uSunSpread: { value: set.sunSpread },
            uMap: { value: new THREE.Vector4() },
            uMapZ: { value: 0 },
        },
        vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: HALO_OCCLUSION_GLSL + \`
            precision highp sampler2D;
            uniform sampler2D tReceivers;
            uniform vec4 uMap;
            uniform float uMapZ;
            void main() {
                \${body}
            }
        \`,
    });
    const sampleBody = \`
        vec4 p = texelFetch( tReceivers, ivec2( int( gl_FragCoord.x ), 0 ), 0 );
        gl_FragColor = vec4( cockpitHaloVisibility( p.xyz, uSunDirGroup, p.w ), cockpitHaloSunFactor( p.xyz, p.w ), 0.0, 1.0 );
    \`;
    const mapBody = \`
        vec2 f = gl_FragCoord.xy / vec2( ${MAP_W}.0, ${MAP_H}.0 );
        vec3 p = vec3( mix( uMap.x, uMap.y, f.x ), mix( uMap.z, uMap.w, f.y ), uMapZ );
        gl_FragColor = vec4( vec3( cockpitHaloVisibility( p, uSunDirGroup, 1.0 ) ), 1.0 );
    \`;
    const aim = (material, set, sun) => {
        const l = sunDirection(sun[0], sun[1]);
        material.uniforms.uSunDirGroup.value.fromArray(l);
        material.uniforms.uHelmetDir.value.fromArray(helmetDirection(l, set.helmetRadii, [0, 0, 0]));
        return l;
    };

    const variants = [
        ['HALO_MAX ' + HALO_MAX_FULL + ', full set', HALO_MAX_FULL, createHaloOccluderSet()],
        ['HALO_MAX ' + HALO_MAX_LOW + ', low set in the full-size arrays', HALO_MAX_LOW, createHaloOccluderSet({ detail: 'low' })],
        ['HALO_MAX ' + HALO_MAX_FALLBACK + ', the fallback program, full-size arrays', HALO_MAX_FALLBACK, createHaloOccluderSet({ detail: 'low', maxCount: HALO_MAX_FALLBACK })],
    ];
    const target = new THREE.WebGLRenderTarget(N, 1, { type: THREE.FloatType, depthBuffer: false });
    const pixels = new Float32Array(N * 4);
    for (const [name, haloMax, set] of variants) {
        const material = makeMaterial(haloMax, set, sampleBody);
        const quad = new FullScreenQuad(material);
        let worst = 0;
        let worstAt = '';
        let worstFactor = 0;
        let shaded = 0;
        for (const share of [1, 0.6]) {
            material.uniforms.uSunShare.value = share;
            for (const sun of SUNS) {
                const l = aim(material, set, sun);
                renderer.setRenderTarget(target);
                quad.render(renderer);
                renderer.readRenderTargetPixels(target, 0, 0, N, 1, pixels);
                for (let i = 0; i < N; i++) {
                    const p = receivers.subarray(i * 4, i * 4 + 3);
                    const visibility = haloVisibility(p, l, receivers[i * 4 + 3], set);
                    if (Math.abs(pixels[i * 4] - visibility) > worst) {
                        worst = Math.abs(pixels[i * 4] - visibility);
                        worstAt = ' at p (' + [...p].map((v) => v.toFixed(4)).join(', ') + '), pen ' + receivers[i * 4 + 3] + ', sun ' + sun.join('/') + ': GPU ' + pixels[i * 4].toFixed(4) + ', CPU ' + visibility.toFixed(4);
                    }
                    worstFactor = Math.max(worstFactor, Math.abs(pixels[i * 4 + 1] - (1 - share * (1 - visibility))));
                    shaded += visibility < 0.5 ? 1 : 0;
                }
            }
        }
        record(name + ': cockpitHaloVisibility matches haloVisibility', worst < 2e-3 && shaded > 100, 'max |Δ| ' + worst.toExponential(2) + worstAt + ', ' + shaded + ' shaded samples');
        record(name + ': cockpitHaloSunFactor = 1 − share·(1 − visibility)', worstFactor < 2e-3, 'max |Δ| ' + worstFactor.toExponential(2));
        material.uniforms.uSunShare.value = 0.005;
        aim(material, set, [20, 0]);
        renderer.setRenderTarget(target);
        quad.render(renderer);
        renderer.readRenderTargetPixels(target, 0, 0, N, 1, pixels);
        let unity = true;
        for (let i = 0; i < N; i++) unity = unity && pixels[i * 4 + 1] === 1;
        record(name + ': no sun share, no test (factor exactly 1)', unity);
        const program = renderer.properties.get(material).currentProgram;
        const gl = renderer.getContext();
        const source = program ? gl.getShaderSource(program.fragmentShader) : '';
        const linked = program ? gl.getProgramParameter(program.program, gl.LINK_STATUS) : false;
        record(name + ': its own program (#define HALO_MAX ' + haloMax + ') links', linked && source.includes('#define HALO_MAX ' + haloMax));
        quad.dispose();
        material.dispose();
    }

    // Evidence: the shadow on the wheel plane, straight from the chunk.
    const set = createHaloOccluderSet();
    const material = makeMaterial(HALO_MAX_FULL, set, mapBody);
    material.uniforms.uMap.value.set(${MAP.x0}, ${MAP.x1}, ${MAP.y0}, ${MAP.y1});
    material.uniforms.uMapZ.value = ${MAP.z};
    const quad = new FullScreenQuad(material);
    const mapTarget = new THREE.WebGLRenderTarget(${MAP_W}, ${MAP_H}, { type: THREE.FloatType, depthBuffer: false });
    const mapPixels = new Float32Array(${MAP_W * MAP_H} * 4);
    for (const [name, elevation, azimuth] of ${JSON.stringify(MAP_SUNS)}) {
        aim(material, set, [elevation, azimuth]);
        renderer.setRenderTarget(mapTarget);
        quad.render(renderer);
        renderer.readRenderTargetPixels(mapTarget, 0, 0, ${MAP_W}, ${MAP_H}, mapPixels);
        const bytes = new Uint8Array(${MAP_W * MAP_H});
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(Math.min(Math.max(mapPixels[i * 4], 0), 1) * 255);
        attach(name, bytes);
    }
    record('wheel-plane maps rendered', true);
    quad.dispose();
    material.dispose();
    mapTarget.dispose();

    const broken = (renderer.info.programs ?? []).filter((program) => program.diagnostics && program.diagnostics.runnable === false);
    record('every halo program compiles and links', broken.length === 0, broken.map((p) => p.name).join(', '));
    target.dispose();
    receiverTexture.dispose();
    renderer.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({ name: 'halo occluders', module: GPU_MODULE, minChecks: 14 });

if (EVIDENCE && gpu.passed) {
    mkdirSync(EVIDENCE, { recursive: true });
    for (const [name, elevation, azimuth] of MAP_SUNS) {
        const gpuBytes = gpu.attachments[name];
        const l = sunDirection(elevation, azimuth);
        const rgba = new Uint8Array(MAP_W * 3 * MAP_H * 4);
        let worst = 0;
        for (let row = 0; row < MAP_H; row++) {
            // GL rows run bottom-up; PNG rows top-down.
            const glRow = MAP_H - 1 - row;
            for (let x = 0; x < MAP_W; x++) {
                const p = [
                    MAP.x0 + (MAP.x1 - MAP.x0) * ((x + 0.5) / MAP_W),
                    MAP.y0 + (MAP.y1 - MAP.y0) * ((glRow + 0.5) / MAP_H),
                    MAP.z,
                ];
                const cpu = Math.round(haloVisibility(p, l, 1) * 255);
                const fromGpu = gpuBytes[glRow * MAP_W + x];
                const difference = Math.min(255, Math.abs(cpu - fromGpu) * 50);
                worst = Math.max(worst, Math.abs(cpu - fromGpu));
                for (const [panel, value] of [[0, fromGpu], [1, cpu], [2, difference]]) {
                    const o = (row * MAP_W * 3 + panel * MAP_W + x) * 4;
                    rgba.set([value, value, value, 255], o);
                }
            }
        }
        const file = join(EVIDENCE, `halo-wheel-plane-${name}.png`);
        writeFileSync(file, encodePng(MAP_W * 3, MAP_H, rgba));
        console.log(`  evidence: ${file} (GPU | CPU | |Δ|×50; worst ${worst} LSB)`);
    }
}

console.log(`\nHalo occluders: ${checks} checks passed${gpu.passed ? ` + ${gpu.passed} on the GPU (SwiftShader)` : ''}.`);

// ── Helpers ──────────────────────────────────────────────────────────────

/** Möller–Trumbore: does the ray p + l·t (t > 1e-4) hit any triangle? */
function rayHitsAny(triangles, p, l) {
    for (let t = 0; t < triangles.length; t += 9) {
        const e1 = [triangles[t + 3] - triangles[t], triangles[t + 4] - triangles[t + 1], triangles[t + 5] - triangles[t + 2]];
        const e2 = [triangles[t + 6] - triangles[t], triangles[t + 7] - triangles[t + 1], triangles[t + 8] - triangles[t + 2]];
        const h = [l[1] * e2[2] - l[2] * e2[1], l[2] * e2[0] - l[0] * e2[2], l[0] * e2[1] - l[1] * e2[0]];
        const det = dot(e1, h);
        if (Math.abs(det) < 1e-12) {
            continue;
        }
        const s = [p[0] - triangles[t], p[1] - triangles[t + 1], p[2] - triangles[t + 2]];
        const u = dot(s, h) / det;
        if (u < 0 || u > 1) {
            continue;
        }
        const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
        const v = dot(l, q) / det;
        if (v < 0 || u + v > 1) {
            continue;
        }
        if (dot(e2, q) / det > 1e-4) {
            return true;
        }
    }
    return false;
}

/**
 * GLB-vs-tubes maps for the report: per sun one row of panels (wheel plane,
 * coaming plane) for the round S1 capsules, the full set and the low set.
 * Black: both shade; red: the GLB shades, the tubes do not; blue: the reverse.
 */
function writeAgreementEvidence(directory) {
    mkdirSync(directory, { recursive: true });
    const suns = [[45, 180], [54, -120], [20, 0], [20, 90], [10, 30], [70, 0], [35, -150]];
    const models = [[ROUND, 'full'], [HALO_TUBES, 'full'], [HALO_TUBES, 'low']];
    const planes = [[0, DENSE_GRID.wheel], [WHEEL_COUNT, DENSE_GRID.coaming]];
    const scale = 3;
    const panelW = DENSE_GRID.coaming[0] * scale + 4;
    const rowH = DENSE_GRID.coaming[1] * scale + 4;
    const width = panelW * planes.length * models.length;
    const height = rowH * suns.length;
    const rgba = new Uint8Array(width * height * 4).fill(160);
    suns.forEach(([elevation, azimuth], row) => {
        const l = sunDirection(elevation, azimuth);
        const truth = castHaloTruth(allTriangles, DENSE_RECEIVERS, l, new Uint8Array(DENSE_RECEIVERS.length / 3));
        models.forEach(([tubes, detail], m) => {
            const model = modelShadow(tubes, detail, l, 0, DENSE_RECEIVERS.length / 3);
            planes.forEach(([from, [nu, nv]], plane) => {
                for (let i = 0; i < nu; i++) {
                    for (let j = 0; j < nv; j++) {
                        const k = from + i * nv + j;
                        const colour = truth[k] && model[k] ? [0, 0, 0] : truth[k] ? [230, 40, 40] : model[k] ? [40, 90, 230] : [255, 255, 255];
                        for (let dy = 0; dy < scale; dy++) {
                            for (let dx = 0; dx < scale; dx++) {
                                const x = (m * planes.length + plane) * panelW + i * scale + dx;
                                // Up (wheel) and ahead (coaming) at the top of each panel.
                                const y = row * rowH + (nv - 1 - j) * scale + dy;
                                rgba.set([...colour, 255], (y * width + x) * 4);
                            }
                        }
                    }
                }
            });
        });
    });
    const file = join(directory, 'halo-glb-vs-tubes.png');
    writeFileSync(file, encodePng(width, height, rgba));
    console.log(`  evidence: ${file} (rows: suns ${suns.map(([e, a]) => `${e}°/${a}°`).join(', ')}; columns: round twins wheel|coaming, flat full, flat low)`);
}

/**
 * The per-frame API as a cockpit update drives it, for the allocation probe.
 *
 * @param {boolean} leak  Control run: also keeps one object per call alive
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const full = createHaloOccluderSet();
    const low = createHaloOccluderSet({ detail: 'low' });
    const capsules = haloCapsules();
    const a = new Float32Array(4 * HALO_MAX_FULL);
    const b = new Float32Array(4 * HALO_MAX_FULL);
    const c = new Float32Array(4 * HALO_MAX_FULL);
    const direction = new Float64Array(3);
    const point = new Float64Array(3);
    const suns = [haloSunDirection(20, 0), haloSunDirection(45, -40), haloSunDirection(70, 120)].map((l) => Float64Array.from(l));
    const sink = new Float64Array(1);
    const kept = new Array(64).fill(null);
    return (i) => {
        const l = suns[i % 3];
        point[0] = -0.2 + (i % 41) * 0.01;
        point[1] = -0.1 + (i % 13) * 0.01;
        point[2] = -0.217;
        helmetDirection(l, full.helmetRadii, direction);
        sink[0] += haloVisibility(point, l, 1, (i & 1) === 0 ? full : low) + direction[0];
        sink[0] += writeHaloCapsules(capsules, a, b, c, 1 + (i % HALO_MAX_FULL));
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}
