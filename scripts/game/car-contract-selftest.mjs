/**
 * The Padok P26 contract (P26 spec 3, 5.3, 6.2 "Scripts"; wave 3) on the
 * shipped public/game-models/padok-car.glb and its generated module
 * resources/js/game/carContract.generated.js:
 *
 * - File: within the 1.3 MB budget; the generated module carries this file's
 *   sha256 / ?v= and exactly its extras.padok (minus prose): never stale.
 * - Boot module (car-w4 plan 2.1): resources/js/game/carBoot.generated.js is
 *   current, PADOK_CAR_BOOT holds exactly the GLB's BOOT_PATHS fields (minus
 *   prose) and its url / version / sha256 / bytes, deep-frozen, <= 7,000 B.
 * - Container: EXT_meshopt_compression only (three r180 has no
 *   KHR_meshopt_compression: gltfpack must never run with -ce khr),
 *   KHR_mesh_quantization, the atlas as lossless WebP (VP8L) 2048 x 512 bound
 *   to padok_paint with clamped mipmapped sampling, single-sided materials,
 *   the copyright and the licence.
 * - three.js GLTFLoader round trip (meshopt decoded): every node the
 *   contract lists (extras.padok.nodes: per LOD, proxy, wheel empties,
 *   hub-local tyres, onboard-hidden, materials) resolves to exactly one mesh
 *   on its material, and every mesh node is listed; the lists match the spec
 *   3.2 node table; quantized meshes sit under unnamed children with
 *   translation and scale, so each node's geometry is baked through its
 *   matrices (the wheels hub-local, under their wheel_* empties); the frame
 *   (ground y 0, centre z 0, 4.6 m, nose +Z), the wheel hubs on
 *   extras.wheels, budgets and draws per LOD, the shadow proxy closed.
 * - COLOR_0 (8-bit after gltfpack): R = AO (baked nodes < 1, unit nodes
 *   exactly 1), G = round(g*4) flags, B = round(b*8) parts, A = round(a*8)
 *   regions / tyre zones, each on its 1/4 or 1/8 grid and uniform per
 *   triangle; the LOD1 lights as part 8 with light ids 1..5 in A.
 * - UVs: the mark and number corners land inside their atlas islands once
 *   padok_paint's KHR_texture_transform is applied (the engine must apply it
 *   too: gltfpack quantizes TEXCOORD_0); mirror_glass carries plain float UVs
 *   spanning 0-1 per glass (spec 3.2, no transform to apply); the textureless
 *   materials carry no UVs at all (a quantized copy would decode to 0-0.25).
 * - extras.padok: the frozen fields (spec 3.3), the wave-3 additions and the
 *   W3-fix ones (lods.phoneSubject, anchors.cooling on the exit panel, lamp
 *   lens colours, onboard framing constants / rigidDepth / per-yaw matrix),
 *   and carDescriptors.js padokDescriptors() on them (+ the LOD0 lamp
 *   centroids measured on the `lights` node) is valid.
 * - Aero: parts 1..3 with explicit hinges (fwFlapR = fwFlapL by its mirror
 *   rule, car wave 5); Straight Mode moves every flap's trailing edge down;
 *   the split faces slide and carry open-air AO (E36).
 * - Car wave 5 / step 5 (errata E33, E35, E40): the camera anchors; the LOD0
 *   halo_pillar = the pillar, the plinth boot and the position-1 pod (bare
 *   nose skin under 'hidden'); region 8 `halo` on the hoop and the pillar
 *   shell only, its finish row the lacquer, its colour the one the halo
 *   showed before in every livery; the satin flag only on the halo faces
 *   that look down or into the cockpit.
 * - W4 contract fix: the cockpit opening starts aft of the design eye (the
 *   engine's shell hangs its side pads beside the helmet) and runs round the
 *   front to the centreline; the race-rival ghost tint clears dE(OKLab x100)
 *   >= 12 against every rival's crown and lower band (prow) under normal /
 *   protan / deutan / tritan vision (p26/validate_geom.delta_e_ok), with the
 *   hologram's brightness floor and the asphalt margin.
 *
 * - Opt-in (--repack <build dir> [--pov <pov_metrics.json>]): the shipped GLB
 *   is reproducible from the tree. pack.mjs still reads live game code (the
 *   halo score goes through haloOccluders.js / haloFit.js, pack/halo-tubes.mjs),
 *   so a change there silently moves the GLB bytes: this repacks the gated
 *   build into a temporary folder and compares its sha256 with the shipped
 *   file's. Needs the generator build (raw.glb, report.json, marks_atlas.png)
 *   and its R1 POV run; --pov defaults to <build>/pov_r1/pov_metrics.json.
 *   Or (step 7 W2.5) --pov-from <packed glb> --pov-ref-build <dir>: pack.mjs
 *   carries the POV fields over from an earlier GLB after proving that GLB is
 *   the reference build's pack and that every input of the POV harness is the
 *   reference build's (pack.mjs header). The guard itself runs on every call,
 *   on two synthetic builds: what it must refuse and what it must let through.
 *
 *   node scripts/game/car-contract-selftest.mjs [--repack <build dir> [--pov <pov_metrics.json> | --pov-from <glb> --pov-ref-build <dir>]]
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { PADOK_CAR_CONTRACT, PADOK_CAR_GLB } from '../../resources/js/game/carContract.generated.js';
import { padokDescriptors, validateDescriptors, WHEEL_KEYS } from '../../resources/js/game/carDescriptors.js';
import { buildGlb, parseGlb } from './car/pack/glb.mjs';
import { contractDrift, POV_HIDDEN, POV_KEYS, povInputDrift, sameData } from './car/pack.mjs';
import { parseWithoutImages } from './lib/car-template.mjs';
import { PADOK_CAR_BOOT } from '../../resources/js/game/carBoot.generated.js';
import { pillarShellTriangles } from '../../resources/js/game/haloFit.js';
import { BOOT_BY_YAW_KEYS, BOOT_PATHS, bootSource, contractOf, PUBLIC_URL, valueAt, VERSION_HEX_LENGTH, withoutProse } from './sync-car-contract.mjs';

const GLB_URL = new URL('../../public/game-models/padok-car.glb', import.meta.url);
const BOOT_URL = new URL('../../resources/js/game/carBoot.generated.js', import.meta.url);
const BOOT_BYTES_MAX = 7000; // car-w4 plan 2.1 (the Game chunk's gzip ceiling has ~8.5 KB headroom)
const GLB_BYTES_MAX = 1300000; // design budgets.glb_bytes_max (spec 3.5)
const COPYRIGHT = '© 2026 Падок (padok.bg)';
const LICENCE = 'All rights reserved — generated by scripts/game/car (GPL-3.0-or-later); Exo 2 font OFL-1.1';

const WHEELS = ['fl', 'fr', 'rl', 'rr'];
/**
 * The spec 3.2 node table (+ errata E2 `controls`), the one place this test names nodes: extras.padok.nodes must say
 * the same, and the checks below work from the contract's lists, as the engine does.
 */
const SPEC_NODES = {
    lod0: ['body', 'halo', 'halo_pillar', 'cockpit_bead', 'headrest', 'mirror_glass', 'lights', 'controls', ...WHEELS.map((w) => `wheel_${w}_tyre`)],
    lod1: ['body__lod1', ...WHEELS.map((w) => `wheel_${w}_tyre__lod1`)],
    lod2: ['body__lod2'],
    proxy: 'shadow_proxy',
    onboardHidden: ['cockpit_bead', 'headrest', 'controls'],
};
/** The materials that sample no texture: gltfpack must not keep (quantized, untransformed) UVs on them. */
const TEXTURELESS = ['padok_trim', 'padok_lights', 'padok_tyre', 'padok_proxy'];
/** COLOR_0.R stays 1.0 on these (spec 3.4, p26/bake.py UNIT nodes). */
const UNIT_AO = new Set(['controls', 'mirror_glass', 'lights', 'shadow_proxy', ...WHEELS.flatMap((w) => [`wheel_${w}_tyre`, `wheel_${w}_tyre__lod1`])]);
const BUDGET = { lod0: [78000, 14], lod1: [14000, 5], lod2: [3000, 1], proxy: [700, 1] };
const PALETTE_SLOTS = ['carbon', 'prow', 'crown', 'blade', 'tcam', 'endplate', 'accent_line', 'lip', 'halo'];
const RIVALS = ['slanchogled', 'lazur', 'lavandula', 'pirin', 'dunav'];
const HALO_FULL = ['pillarUpper', 'pillarLower', 'junction', 'hoopFront', 'hoopSide', 'hoopRear', 'hoopLeg'];

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const close = (a, b, tol) => Math.abs(a - b) <= tol;
const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

const bytes = readFileSync(GLB_URL);
const { json, bin } = parseGlb(bytes);
const extras = json.nodes.find((node) => node.name === 'padok_car')?.extras?.padok;
const LOD0 = extras.nodes.lod0;
const LOD1 = extras.nodes.lod1;
const LOD2 = extras.nodes.lod2;
const MATERIAL_OF = extras.nodes.material;

// ── file and generated module ───────────────────────────────────────────
check('padok-car.glb is within the 1.3 MB budget', () => {
    assert.ok(bytes.length <= GLB_BYTES_MAX, `${bytes.length} B > ${GLB_BYTES_MAX} B`);
});
check('carContract.generated.js describes THIS file (sha256, ?v=, size): re-run sync-car-contract.mjs after a repack', () => {
    const sha = createHash('sha256').update(bytes).digest('hex');
    assert.equal(PADOK_CAR_GLB.sha256, sha);
    assert.equal(PADOK_CAR_GLB.bytes, bytes.length);
    assert.equal(PADOK_CAR_GLB.version, sha.slice(0, VERSION_HEX_LENGTH));
    assert.equal(PADOK_CAR_GLB.url, `${PUBLIC_URL}?v=${sha.slice(0, VERSION_HEX_LENGTH)}`);
});
check('carContract.generated.js holds exactly the GLB\'s extras.padok without prose', () => {
    assert.deepEqual(PADOK_CAR_CONTRACT, contractOf(bytes).contract);
});
check('carBoot.generated.js is current: PADOK_CAR_BOOT = the GLB\'s url / version / sha256 / bytes + its BOOT_PATHS fields without prose', () => {
    const data = contractOf(bytes);
    assert.equal(readFileSync(BOOT_URL, 'utf8'), bootSource(data), 'stale: run node scripts/game/sync-car-contract.mjs');
    for (const key of ['url', 'version', 'sha256', 'bytes']) assert.equal(PADOK_CAR_BOOT[key], data.glb[key], key);
    for (const [to, from, rowKeys] of BOOT_PATHS) {
        const expected = withoutProse(valueAt(extras, from));
        if (!rowKeys) {
            assert.deepEqual(valueAt(PADOK_CAR_BOOT, to), expected, `${to} <- ${from}`);
            continue;
        }
        const rows = valueAt(PADOK_CAR_BOOT, to);
        assert.deepEqual(Object.keys(rows), Object.keys(expected), `${to}: the same rows as ${from}`);
        for (const [id, row] of Object.entries(rows)) {
            assert.deepEqual(Object.keys(row), [...rowKeys], `${to}.${id}: only ${rowKeys}`);
            for (const key of rowKeys) assert.equal(row[key], expected[id][key], `${to}.${id}.${key} <- ${from}`);
        }
    }
    assert.deepEqual(Object.keys(PADOK_CAR_BOOT), ['url', 'version', 'sha256', 'bytes', 'eye', 'cockpit', 'onboard', 'halo', 'lods', 'regions']);
    assert.ok(!('source' in PADOK_CAR_BOOT.halo.tubes) && !('note' in PADOK_CAR_BOOT.lods), 'prose / provenance stays in the GLB');
    // the per-yaw matrix diagnostics (configs, nearestRoadView) stay in the GLB: the Game chunk carries the depths only
    assert.deepEqual(BOOT_BY_YAW_KEYS, ['farthestCar', 'nearestRoad', 'rigidDepthHolds']);
    for (const row of Object.values(PADOK_CAR_BOOT.onboard.byYaw)) {
        assert.ok(Number.isFinite(row.farthestCar) && Number.isFinite(row.nearestRoad) && typeof row.rigidDepthHolds === 'boolean');
    }
});
check(`carBoot.generated.js is deep-frozen and <= ${BOOT_BYTES_MAX} B`, () => {
    const size = readFileSync(BOOT_URL).length;
    assert.ok(size <= BOOT_BYTES_MAX, `${size} B > ${BOOT_BYTES_MAX} B`);
    const open = [];
    const walk = (value, path) => {
        if (value === null || typeof value !== 'object') return;
        if (!Object.isFrozen(value)) open.push(path);
        for (const [key, child] of Object.entries(value)) walk(child, `${path}.${key}`);
    };
    walk(PADOK_CAR_BOOT, 'PADOK_CAR_BOOT');
    assert.deepEqual(open, []);
});

// ── container ───────────────────────────────────────────────────────────
check('extensions: EXT_meshopt_compression (never KHR_meshopt_compression), quantization, WebP, texture transform only', () => {
    const used = new Set(json.extensionsUsed ?? []);
    const allowed = new Set(['EXT_meshopt_compression', 'KHR_mesh_quantization', 'EXT_texture_webp', 'KHR_texture_transform']);
    assert.ok(!used.has('KHR_meshopt_compression'), 'gltfpack ran with -ce khr: three r180 cannot load it');
    assert.ok(used.has('EXT_meshopt_compression') && used.has('KHR_mesh_quantization'), [...used].join(', '));
    for (const name of used) assert.ok(allowed.has(name), `unexpected extension ${name}`);
    assert.ok((json.extensionsRequired ?? []).includes('EXT_meshopt_compression'));
    const views = json.bufferViews.filter((view) => view.extensions?.KHR_meshopt_compression);
    assert.equal(views.length, 0);
});
check('asset copyright and extras licence (lead decision W3)', () => {
    assert.equal(json.asset.copyright, COPYRIGHT);
    assert.equal(extras.copyright, COPYRIGHT);
    assert.equal(extras.licence, LICENCE);
});
check('materials: the six P26 materials, all single-sided (FrontSide)', () => {
    assert.deepEqual(json.materials.map((m) => m.name).sort(), ['padok_lights', 'padok_mirror_glass', 'padok_paint', 'padok_proxy', 'padok_trim', 'padok_tyre']);
    for (const material of json.materials) assert.ok(!material.doubleSided, `${material.name} is double-sided`);
});
const paint = json.materials.find((m) => m.name === 'padok_paint');
const paintInfo = paint.pbrMetallicRoughness.baseColorTexture;
check('padok_paint samples the marks atlas: lossless WebP (VP8L) 2048 x 512, clamped, mipmapped', () => {
    const texture = json.textures[paintInfo.index];
    const image = json.images[texture.extensions.EXT_texture_webp.source];
    assert.equal(texture.source, undefined, 'a PNG fallback would ship twice');
    assert.equal(image.mimeType, 'image/webp');
    const view = json.bufferViews[image.bufferView];
    const webp = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    assert.equal(webp.toString('ascii', 0, 4), 'RIFF');
    assert.equal(webp.toString('ascii', 12, 16), 'VP8L', 'the atlas is SDF data: it must be lossless');
    const header = webp.readUInt32LE(21);
    assert.equal((header & 0x3fff) + 1, extras.marks.atlas[0]);
    assert.equal(((header >>> 14) & 0x3fff) + 1, extras.marks.atlas[1]);
    const sampler = json.samplers[texture.sampler];
    assert.deepEqual([sampler.wrapS, sampler.wrapT, sampler.magFilter, sampler.minFilter], [33071, 33071, 9729, 9987]);
});

// ── three.js round trip ─────────────────────────────────────────────────
const scene = await parseWithoutImages(bytes);
scene.updateMatrixWorld(true);

/** The node's meshes baked to Float32 in the frame of `relativeTo` (dequantizes the positions). */
function baked(name, relativeTo = 'padok_car') {
    const node = scene.getObjectByName(name);
    assert.ok(node, `no node ${name}`);
    const base = new THREE.Matrix4().copy(scene.getObjectByName(relativeTo).matrixWorld).invert();
    const meshes = [];
    node.traverse((child) => {
        if (child.isMesh) meshes.push(child);
    });
    assert.equal(meshes.length, 1, `${name}: ${meshes.length} meshes`);
    const mesh = meshes[0];
    const matrix = new THREE.Matrix4().multiplyMatrices(base, mesh.matrixWorld);
    const position = mesh.geometry.getAttribute('position');
    const out = new Float32Array(position.count * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
        v.set(position.getX(i), position.getY(i), position.getZ(i)).applyMatrix4(matrix);
        out[i * 3] = v.x;
        out[i * 3 + 1] = v.y;
        out[i * 3 + 2] = v.z;
    }
    return { mesh, positions: out, index: mesh.geometry.index ? Array.from(mesh.geometry.index.array) : null, geometry: mesh.geometry };
}

const triangles = (b) => (b.index ? b.index.length : b.positions.length / 3) / 3;
const hubOf = (name) => (extras.nodes.hubLocal[name] === undefined ? null : extras.nodes.wheels[extras.nodes.hubLocal[name]]);

check('extras.padok.nodes matches the spec 3.2 node table (per LOD, proxy, onboard-hidden, wheels, hub-local tyres)', () => {
    const n = extras.nodes;
    for (const key of ['lod0', 'lod1', 'lod2']) assert.deepEqual([...n[key]].sort(), [...SPEC_NODES[key]].sort(), key);
    assert.equal(n.proxy, SPEC_NODES.proxy);
    assert.deepEqual([...n.onboardHidden].sort(), [...SPEC_NODES.onboardHidden].sort());
    assert.ok(n.onboardHidden.every((name) => n.lod0.includes(name)), 'onboard-hidden nodes are LOD0 nodes');
    assert.deepEqual(n.wheels, Object.fromEntries(WHEELS.map((w) => [w, `wheel_${w}`])));
    const tyres = [...n.lod0, ...n.lod1].filter((name) => name.startsWith('wheel_'));
    assert.deepEqual(Object.keys(n.hubLocal).sort(), tyres.sort(), 'every tyre node is hub-local, nothing else');
    for (const [name, wheel] of Object.entries(n.hubLocal)) assert.ok(name.startsWith(`wheel_${wheel}_tyre`), `${name} -> ${wheel}`);
    assert.deepEqual(Object.keys(n.material).sort(), [...n.lod0, ...n.lod1, ...n.lod2, n.proxy].sort(), 'a material per listed node');
});

const nodes = {};
for (const name of [...LOD0, ...LOD1, ...LOD2, extras.nodes.proxy]) {
    nodes[name] = baked(name, hubOf(name) ?? 'padok_car');
}

check('every contract node is found by name, one mesh each, on its material; every mesh node is listed; hub-local tyres sit under their wheel empty', () => {
    for (const [name, b] of Object.entries(nodes)) {
        assert.equal(b.mesh.material.name, MATERIAL_OF[name], name);
        assert.equal(b.mesh.material.side, THREE.FrontSide, `${name} must render FrontSide`);
        const hub = hubOf(name);
        if (hub) assert.equal(scene.getObjectByName(name).parent?.name, hub, `${name} under ${hub}`);
    }
    for (const empty of Object.values(extras.nodes.wheels)) assert.ok(scene.getObjectByName(empty), empty);
    const listed = new Set(Object.keys(nodes));
    const meshNode = (node) => node.mesh !== undefined || (node.children ?? []).some((c) => json.nodes[c].mesh !== undefined && !json.nodes[c].name);
    const unlisted = json.nodes.filter((node) => node.name && meshNode(node)).map((node) => node.name).filter((name) => !listed.has(name));
    assert.deepEqual(unlisted, [], 'mesh nodes missing from extras.padok.nodes');
});

function bbox(names) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const name of names) {
        const b = nodes[name];
        const offset = hubOf(name) ? scene.getObjectByName(hubOf(name)).position : { x: 0, y: 0, z: 0 };
        for (let i = 0; i < b.positions.length; i += 3) {
            const p = [b.positions[i] + offset.x, b.positions[i + 1] + offset.y, b.positions[i + 2] + offset.z];
            for (let k = 0; k < 3; k++) {
                min[k] = Math.min(min[k], p[k]);
                max[k] = Math.max(max[k], p[k]);
            }
        }
    }
    return { min, max };
}

check('frame (spec 3.1): LOD0 on the ground at y 0, its bbox centred on z 0, 4.6 m long, the nose at +Z', () => {
    const { min, max } = bbox(LOD0);
    assert.ok(close(min[1], 0, 0.0005), `ground ${min[1]}`);
    assert.ok(close((min[2] + max[2]) / 2, 0, 0.001), `centre z ${(min[2] + max[2]) / 2}`);
    assert.ok(close(max[2] - min[2], 4.6, 0.002), `length ${max[2] - min[2]}`);
    assert.ok(extras.wheels.fl.hub[2] > 0 && extras.wheels.rl.hub[2] < 0, 'front axle at +Z');
    assert.ok(close(min[0], -max[0], 0.001), `symmetric in x: ${min[0]} / ${max[0]}`);
});
check('the wheel empties sit on extras.wheels hubs, the tyres hub-local (radius and width)', () => {
    for (const w of WHEELS) {
        const p = scene.getObjectByName(`wheel_${w}`).position;
        const hub = extras.wheels[w].hub;
        assert.ok(close(p.x, hub[0], 0.0005) && close(p.y, hub[1], 0.0005) && close(p.z, hub[2], 0.0005), `wheel_${w} at ${p.toArray()} vs ${hub}`);
        const tyre = nodes[LOD0.find((name) => extras.nodes.hubLocal[name] === w)].positions;
        let r = 0;
        let wx = 0;
        for (let i = 0; i < tyre.length; i += 3) {
            r = Math.max(r, Math.hypot(tyre[i + 1], tyre[i + 2]));
            wx = Math.max(wx, Math.abs(tyre[i]));
        }
        assert.ok(close(r, extras.wheels[w].radius, 0.001), `wheel_${w} radius ${r} vs ${extras.wheels[w].radius}`);
        assert.ok(wx <= extras.wheels[w].width / 2 + 0.03, `wheel_${w} half width ${wx}`);
    }
});
check('budgets and draws per LOD (spec 3.5, design budgets): LOD0 <= 78k / 14 (+ helmet, link rig), LOD1 14k / 5, LOD2 3k / 1, proxy 700', () => {
    const sum = (names) => names.reduce((total, name) => total + triangles(nodes[name]), 0);
    assert.ok(sum(LOD0) <= BUDGET.lod0[0], `LOD0 ${sum(LOD0)}`);
    assert.ok(LOD0.length + 2 <= BUDGET.lod0[1], 'LOD0 draws');
    assert.ok(sum(LOD1) <= BUDGET.lod1[0] && LOD1.length <= BUDGET.lod1[1], `LOD1 ${sum(LOD1)}`);
    assert.ok(sum(LOD2) <= BUDGET.lod2[0] && LOD2.length <= BUDGET.lod2[1], `LOD2 ${sum(LOD2)}`);
    const proxy = triangles(nodes[extras.nodes.proxy]);
    assert.ok(proxy <= BUDGET.proxy[0], `proxy ${proxy}`);
    console.log(`    LOD0 ${sum(LOD0)}, LOD1 ${sum(LOD1)}, LOD2 ${sum(LOD2)}, proxy ${proxy} triangles`);
});
check('the shadow proxy is closed (every edge shared by an even number of triangles, welded by position)', () => {
    const b = nodes[extras.nodes.proxy];
    const key = (i) => `${Math.round(b.positions[i * 3] * 1e5)},${Math.round(b.positions[i * 3 + 1] * 1e5)},${Math.round(b.positions[i * 3 + 2] * 1e5)}`;
    const edges = new Map();
    const idx = b.index ?? [...Array(b.positions.length / 3).keys()];
    for (let t = 0; t < idx.length; t += 3) {
        for (let k = 0; k < 3; k++) {
            const a = key(idx[t + k]);
            const c = key(idx[t + ((k + 1) % 3)]);
            const e = a < c ? `${a}|${c}` : `${c}|${a}`;
            edges.set(e, (edges.get(e) ?? 0) + 1);
        }
    }
    const open = [...edges.values()].filter((n) => n % 2 === 1).length;
    assert.equal(open, 0, `${open} open edges`);
});

// ── COLOR_0 ─────────────────────────────────────────────────────────────
function decoded(name) {
    const color = nodes[name].geometry.getAttribute('color');
    assert.ok(color && color.itemSize === 4, `${name}: COLOR_0 RGBA`);
    const n = color.count;
    const out = { ao: new Float32Array(n), flag: new Int8Array(n), part: new Int8Array(n), region: new Int8Array(n), worstGrid: 0 };
    for (let i = 0; i < n; i++) {
        const [r, g, b, a] = [color.getX(i), color.getY(i), color.getZ(i), color.getW(i)];
        out.ao[i] = r;
        out.flag[i] = Math.round(g * 4);
        out.part[i] = Math.round(b * 8);
        out.region[i] = Math.round(a * 8);
        out.worstGrid = Math.max(out.worstGrid, Math.abs(g * 4 - out.flag[i]), Math.abs(b * 8 - out.part[i]), Math.abs(a * 8 - out.region[i]));
    }
    return out;
}
const colours = Object.fromEntries(Object.keys(nodes).map((name) => [name, decoded(name)]));
check('COLOR_0 is 8-bit normalized RGBA and every id channel sits on its grid (G 1/4, B 1/8, A 1/8)', () => {
    for (const [name, c] of Object.entries(colours)) {
        const color = nodes[name].geometry.getAttribute('color');
        assert.ok(color.normalized && color.array instanceof Uint8Array, `${name}: ${color.array.constructor.name}`);
        assert.ok(c.worstGrid < 0.05, `${name}: off the id grid by ${c.worstGrid}`);
    }
});
check('R = AO: baked on the LOD0 paint / trim nodes and the LOD1 / LOD2 bodies, exactly 1.0 on the unit nodes', () => {
    for (const [name, c] of Object.entries(colours)) {
        const mean = c.ao.reduce((s, v) => s + v, 0) / c.ao.length;
        if (UNIT_AO.has(name)) {
            assert.ok(c.ao.every((v) => v === 1), `${name}: not unit AO`);
        } else {
            assert.ok(mean < 0.98 && c.ao.every((v) => v >= 0 && v <= 1), `${name}: mean AO ${mean}`);
        }
    }
});
check('G / B / A ids per node: flags 0-4, parts 0-7 (body) / 0-3 + 8 (LOD1) / 0 + 3 (LOD2: the RW flap still moves), lights 1-5, regions and tyre zones 0-7 (+ 8 halo on halo / halo_pillar, E40)', () => {
    const set = (a) => new Set(a);
    const within = (values, allowed, label) => {
        for (const v of set(values)) assert.ok(allowed.includes(v), `${label}: ${v}`);
    };
    for (const [name, c] of Object.entries(colours)) {
        within(c.flag, [0, 1, 2, 3, 4], `${name} flag`);
        within(c.region, name === 'halo' || name === 'halo_pillar' ? [0, 1, 2, 3, 4, 5, 6, 7, 8] : [0, 1, 2, 3, 4, 5, 6, 7], `${name} region / zone`);
        const parts = { body: [0, 1, 2, 3, 4, 5, 6, 7], body__lod1: [0, 1, 2, 3, 8], body__lod2: [0, 3], lights: [1, 2, 3, 4, 5] }[name] ?? [0];
        assert.deepEqual([...set(c.part)].sort((a, b) => a - b), parts, `${name} part ids`);
    }
});
check('LOD1 lights (registry.LOD1_LIGHTS): part 8 faces carry light ids 1..5 in A, flag 0', () => {
    const c = colours.body__lod1;
    const ids = new Map();
    for (let i = 0; i < c.part.length; i++) {
        if (c.part[i] !== 8) continue;
        assert.equal(c.flag[i], 0);
        ids.set(c.region[i], (ids.get(c.region[i]) ?? 0) + 1);
    }
    assert.deepEqual([...ids.keys()].sort(), [1, 2, 3, 4, 5], `light ids ${[...ids.keys()]}`);
    for (const [id, count] of ids) assert.ok(count >= 3, `light ${id}: ${count} vertices`);
    assert.equal(extras.lights.lod1.partId, 8);
});
check('ids are uniform per triangle (region / flag boundaries on edge loops, vertices split)', () => {
    for (const name of ['body', 'body__lod1', 'body__lod2', 'halo', 'halo_pillar', 'controls']) {
        const c = colours[name];
        const idx = nodes[name].index;
        let mixed = 0;
        for (let t = 0; t < idx.length; t += 3) {
            const [a, b, d] = [idx[t], idx[t + 1], idx[t + 2]];
            if (c.flag[a] !== c.flag[b] || c.flag[a] !== c.flag[d] || c.part[a] !== c.part[b] || c.part[a] !== c.part[d]
                || c.region[a] !== c.region[b] || c.region[a] !== c.region[d]) mixed++;
        }
        assert.equal(mixed, 0, `${name}: ${mixed} mixed triangles`);
    }
});

// ── UVs and the atlas ───────────────────────────────────────────────────
check('mark (flag 1) and number (flag 3) corners land inside their atlas islands through padok_paint\'s KHR_texture_transform', () => {
    const transform = paintInfo.extensions?.KHR_texture_transform ?? {};
    const [ou, ov] = transform.offset ?? [0, 0];
    const [su, sv] = transform.scale ?? [1, 1];
    assert.ok(!transform.rotation, 'no UV rotation');
    const [w, h] = extras.marks.atlas;
    const rects = Object.values(extras.marks.islands).map((island) => island.rect);
    const uv = nodes.body.geometry.getAttribute('uv');
    assert.ok(uv, 'body keeps TEXCOORD_0');
    const c = colours.body;
    let marked = 0;
    let outside = 0;
    for (let i = 0; i < uv.count; i++) {
        if (c.flag[i] !== 1 && c.flag[i] !== 3) continue;
        marked++;
        const x = (uv.getX(i) * su + ou) * w;
        const y = (uv.getY(i) * sv + ov) * h;
        if (!rects.some(([rx, ry, rw, rh]) => x >= rx - 1 && x <= rx + rw + 1 && y >= ry - 1 && y <= ry + rh + 1)) outside++;
    }
    assert.ok(marked > 500, `${marked} mark corners`);
    assert.equal(outside, 0, `${outside} of ${marked} mark corners outside every island`);
    // Step 7 W2.5 (cars-02 / P4): body__lod1 carries the two Padok wordmarks (flag 1 only) through their own LOD1
    // islands, never a LOD0 island (a LOD0-density island on the phone's LOD1 was the W2 gate r1 fleck); LOD2 no ink
    const lod1Rects = Object.entries(extras.marks.islands).filter(([, island]) => island.lod === 1);
    assert.deepEqual(lod1Rects.map(([name]) => name).sort(), ['wordmark_engine_cover_lod1', 'wordmark_flank_lod1']);
    const uv1 = nodes.body__lod1.geometry.getAttribute('uv');
    const c1 = colours.body__lod1;
    let marked1 = 0;
    let outside1 = 0;
    for (let i = 0; i < uv1.count; i++) {
        if (c1.flag[i] === 3) assert.fail('LOD1 carries no number ink (flag 3)');
        if (c1.flag[i] !== 1) continue;
        marked1++;
        const x = (uv1.getX(i) * su + ou) * w;
        const y = (uv1.getY(i) * sv + ov) * h;
        if (!lod1Rects.some(([, { rect: [rx, ry, rw, rh] }]) => x >= rx - 1 && x <= rx + rw + 1 && y >= ry - 1 && y <= ry + rh + 1)) outside1++;
    }
    assert.ok(marked1 > 60, `${marked1} LOD1 mark corners`);
    assert.equal(outside1, 0, `${outside1} of ${marked1} LOD1 mark corners outside the LOD1 islands`);
    assert.ok(!colours.body__lod2.flag.some((f) => f === 1 || f === 3), 'LOD2 carries no ink');
    for (const [name, material] of Object.entries(MATERIAL_OF)) {
        if (material === 'padok_paint') assert.ok(nodes[name].geometry.getAttribute('uv'), `${name} keeps TEXCOORD_0`);
    }
});
check('mirror_glass: plain float UVs spanning exactly 0-1 per glass after a stock GLTFLoader load (spec 3.2), no transform to apply', () => {
    const material = json.materials.find((m) => m.name === 'padok_mirror_glass');
    assert.equal(material.pbrMetallicRoughness?.baseColorTexture, undefined, 'the glass samples no texture in the GLB (wave 5 binds the mirror)');
    const uv = nodes.mirror_glass.geometry.getAttribute('uv');
    assert.ok(uv && uv.array instanceof Float32Array && !uv.normalized, `mirror_glass uv ${uv?.array.constructor.name}`);
    const positions = nodes.mirror_glass.positions;
    for (const [label, side] of [['left (+x)', 1], ['right (-x)', -1]]) {
        const min = [Infinity, Infinity];
        const max = [-Infinity, -Infinity];
        let n = 0;
        for (let i = 0; i < uv.count; i++) {
            if (Math.sign(positions[i * 3]) !== side) continue;
            n++;
            for (const [k, v] of [[0, uv.getX(i)], [1, uv.getY(i)]]) {
                min[k] = Math.min(min[k], v);
                max[k] = Math.max(max[k], v);
            }
        }
        assert.ok(n > 20, `${label} glass: ${n} vertices`);
        assert.deepEqual([min, max], [[0, 0], [1, 1]], `${label} glass UVs`);
    }
});
check('the textureless materials carry no UVs (gltfpack without -kv: a quantized copy would decode to 0-0.25)', () => {
    for (const [name, material] of Object.entries(MATERIAL_OF)) {
        if (TEXTURELESS.includes(material)) assert.equal(nodes[name].geometry.getAttribute('uv'), undefined, `${name} (${material})`);
    }
});

// ── extras.padok ────────────────────────────────────────────────────────
check('frozen fields (spec 3.3): contract, wheels, light ids, exhaust, halo.tubes.full, eye.design', () => {
    assert.equal(extras.contract, 1);
    for (const key of WHEEL_KEYS) {
        const wheel = extras.wheels[key];
        assert.ok(isVec3(wheel.hub), `${key}.hub`);
        for (const field of ['radius', 'width', 'tread', 'rimRadius']) assert.ok(Number.isFinite(wheel[field]) && wheel[field] > 0, `${key}.${field}`);
    }
    assert.equal(extras.lights.rain.id, 1);
    assert.deepEqual(extras.lights.endplate.ids, [2, 3]);
    assert.deepEqual(extras.lights.mirror.ids, [4, 5]);
    assert.ok(isVec3(extras.anchors.exhaust.pos) && isVec3(extras.anchors.exhaust.dir));
    assert.deepEqual(extras.halo.tubes.full.map((p) => p.name), HALO_FULL);
    for (const piece of extras.halo.tubes.full) {
        assert.ok(isVec3(piece.a) && isVec3(piece.b) && isVec3(piece.across) && piece.radius > 0, piece.name);
    }
    assert.ok(isVec3(extras.eye.design));
});
check('wave-3 fields: helmet (E1 / E10), cockpit opening, brakes, onboard, marks, numbers, lods, cams, generator', () => {
    const e = extras;
    assert.deepEqual(e.eye.designEyeOffset.map((v) => Math.round(v * 1e4)), e.eye.design.map((v, k) => Math.round((v - e.eye.helmetAnchor[k]) * 1e4)));
    assert.equal(e.helmet.visor.tint, '#1A1F2B');
    assert.equal(e.helmet.crest.slot, 'crown');
    assert.ok(e.cockpit.opening.length >= 20 && e.cockpit.opening.every(isVec3), 'opening >= 20 points');
    assert.ok(e.cockpit.opening.every((p) => p[0] >= 0) && e.cockpit.opening.at(-1)[0] === 0, 'the left half, ending on the centreline');
    assert.equal(e.cockpit.floorY, 0.4);
    for (const axle of ['front', 'rear']) assert.ok(e.brakes[axle].drumRadius > 0 && e.brakes[axle].inboard.length === 2);
    assert.ok(e.onboard.minRoadDepth >= 3.0, `minRoadDepth ${e.onboard.minRoadDepth} (D4: >= 3.0)`);
    assert.ok(e.onboard.maxCarDepth > 0 && e.onboard.maxCarDepth < e.onboard.minRoadDepth);
    for (const k of ['haloDepth', 'mirrorDepth']) assert.ok(e.onboard[k][0] > 0 && e.onboard[k][1] > e.onboard[k][0], k);
    assert.deepEqual(e.marks.channels, { r: 'light ink', g: 'red ink', b: 'dark ink' });
    assert.equal(e.marks.colorSpace, 'NoColorSpace');
    assert.ok(Object.keys(e.numbers.islands).length >= 3);
    const { note: lodsNote, ...lods } = e.lods;
    assert.deepEqual(lods, { metric: 'projected', refFovV: 57.1, desktop: [15, 80], phone: [0, 60], hysteresis: 0.1, phoneSubject: [15, 60] });
    assert.ok(typeof lodsNote === 'string' && lodsNote.includes('phoneSubject'));
    assert.equal(e.lods.phoneSubject[0], e.lods.desktop[0], 'a phone hero shot switches LOD0 -> LOD1 where the desktop does');
    assert.equal(e.lods.phoneSubject[1], e.lods.phone[1]);
    for (const cam of ['tcam', 'pos1', 'noseL', 'noseR', 'rear']) assert.ok(isVec3(e.anchors.cams[cam].pos) && isVec3(e.anchors.cams[cam].dir), cam);
    for (const k of ['git', 'tree', 'spec', 'designSha256', 'atlasSha256']) assert.ok(e.generator[k], `generator.${k}`);
    assert.match(e.generator.font.sha256, /^[0-9a-f]{64}$/);
    assert.ok(e.halo.tubes.low.length === 4 && e.halo.fit.full.iou >= 0.8 && e.halo.fit.low.iou >= 0.7, `halo shadow IoU ${JSON.stringify(e.halo.fit)}`);
});
check('W3 fix fields: onboard framing constants, rigidDepth (+ per-yaw matrix), lamp lens colours, cooling anchor', () => {
    const o = extras.onboard;
    assert.match(o.framing.key, /^p\d+_f-?\d+_r[\d.]+_c[\d.]+$/);
    assert.deepEqual(Object.keys(o.framing.constants).sort(), ['closeDeg', 'forwardMm', 'fullFloorNdc', 'liftMm', 'pitchDeg', 'rimDeg', 'sideMm']);
    assert.ok(Object.values(o.framing.constants).every(Number.isFinite));
    assert.equal(o.framing.constants.pitchDeg, o.measure.pitch_deg, 'the depth measure used the adopted pitch');
    assert.deepEqual(o.rigidDepth, [Math.round((o.maxCarDepth + 0.1) * 1000) / 1000, Math.round((o.minRoadDepth - 0.2) * 1000) / 1000]);
    assert.ok(o.rigidDepth[0] < o.rigidDepth[1], `rigidDepth ${o.rigidDepth}`);
    assert.equal(o.matrix.byYaw['0'].rigidDepthHolds, true, 'every head-yaw-0 matrix view keeps road and car outside rigidDepth');
    for (const [yaw, row] of Object.entries(o.matrix.byYaw)) {
        assert.equal(row.rigidDepthHolds, row.farthestCar < o.rigidDepth[0] && row.nearestRoad > o.rigidDepth[1], yaw);
    }
    const hex = /^#[0-9A-F]{6}$/;
    const l = extras.lights;
    assert.equal(l.rain.colour, extras.regions.liveries.padok.lights);
    assert.equal(l.endplate.colour, l.rain.colour, 'the endplate lamps are red like the rain light');
    assert.equal(l.mirror.colour, '#FFA829', 'the mirror lateral lights are amber (rearLights.js LAMP_DISPLAY.amber.core)');
    for (const kind of ['rain', 'endplate', 'mirror']) assert.match(l[kind].colour, hex, kind);
    const cooling = extras.anchors.cooling;
    assert.ok(isVec3(cooling.pos) && isVec3(cooling.dir), 'anchors.cooling {pos, dir}');
    assert.equal(cooling.pos[0], 0, 'on the centreline');
    assert.ok(cooling.dir[2] < -0.99, `rearward: ${cooling.dir}`);
    assert.ok(cooling.pos[2] < extras.eye.design[2] && cooling.pos[2] > extras.anchors.exhaust.pos[2], 'behind the cockpit, ahead of the exhaust exit');
    // on the exit panel's rear face: within 4 cm of a body vertex (the panel is a 9 x 3 grid of ~3 cm cells)
    const body = nodes.body.positions;
    let nearest = Infinity;
    for (let i = 0; i < body.length; i += 3) {
        nearest = Math.min(nearest, Math.hypot(body[i] - cooling.pos[0], body[i + 1] - cooling.pos[1], body[i + 2] - cooling.pos[2]));
    }
    assert.ok(nearest < 0.04, `cooling anchor ${(nearest * 1000).toFixed(1)} mm from the nearest body vertex`);
    assert.ok(cooling.size.every((v) => v > 0.05 && v < 0.3), `exit panel ${cooling.size}`);
});
check(`palettes: "padok" + the five rivals, all ${PALETTE_SLOTS.length} slots each (E40: + halo), names and numbers (spec 4.6)`, () => {
    const r = extras.regions;
    assert.deepEqual(Object.keys(r.palettes).sort(), ['padok', ...RIVALS].sort());
    assert.equal(r.default, 'padok');
    for (const [key, slots] of Object.entries(r.palettes)) {
        assert.deepEqual(Object.keys(slots).sort(), [...PALETTE_SLOTS].sort(), key);
        for (const hex of Object.values(slots)) assert.match(hex, /^#[0-9A-F]{6}$/);
    }
    assert.deepEqual(RIVALS.map((k) => r.liveries[k].number), [9, 21, 38, 52, 70]);
    assert.equal(r.liveries.padok.number, 26);
    assert.ok(!('A' in r.palettes) && !('B' in r.palettes) && !('C' in r.palettes), 'only the shipped palettes, under the contract name');
});

/** LOD0 lamp centroids per light id, as the engine measures them (spec 3.3: centroids of the lights mesh). */
function lightCentroids() {
    const b = nodes.lights;
    const c = colours.lights;
    const sums = new Map();
    for (let i = 0; i < c.part.length; i++) {
        const s = sums.get(c.part[i]) ?? [0, 0, 0, 0];
        s[0] += b.positions[i * 3];
        s[1] += b.positions[i * 3 + 1];
        s[2] += b.positions[i * 3 + 2];
        s[3]++;
        sums.set(c.part[i], s);
    }
    const out = {};
    for (const [id, s] of sums) {
        const p = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
        // the rain light is on the centreline: quantization leaves its centroid a fraction of a millimetre off x 0
        if (Math.abs(p[0]) < 0.001) p[0] = 0;
        out[id] = p;
    }
    return out;
}
check('padokDescriptors(extras, lamp centroids) is valid and carries the contract (carDescriptors.js)', () => {
    const centroids = lightCentroids();
    assert.deepEqual(Object.keys(centroids).map(Number).sort(), [1, 2, 3, 4, 5]);
    assert.ok(centroids[1][2] < -2.0 && centroids[1][0] === 0, `rain light at the tail on the centreline: ${centroids[1]}`);
    assert.ok(centroids[2][0] > 0.3 && centroids[3][0] < -0.3, 'endplate lights L (+x) / R (-x)');
    assert.ok(centroids[4][0] > 0.5 && centroids[5][0] < -0.5 && centroids[4][2] > extras.eye.design[2], 'mirror lights L / R, ahead of the eye');
    const d = padokDescriptors(extras, centroids);
    assert.ok(d, 'padokDescriptors returned null');
    assert.deepEqual(validateDescriptors(d), []);
    assert.equal(d.source, 'padok');
    assert.equal(d.lamps.length, 5);
    assert.deepEqual(d.eye.design, extras.eye.design);
    assert.deepEqual(d.halo.helmet.eyeOffset, extras.eye.designEyeOffset);
    assert.equal(d.halo.tubes.full.length, 7);
    assert.equal(d.halo.tubes.low.length, 4);
    assert.ok(d.haloPillar, 'the pillar from pillarLower / pillarUpper');
    // carDescriptors.copyLods carries the whole table, the W3 fix's phoneSubject (errata E26) included
    assert.deepEqual(d.lods, withoutProse(extras.lods));
    assert.deepEqual(d.lods.phoneSubject, extras.lods.phoneSubject, 'phoneSubject comes from the contract, not from the phone table');
    assert.deepEqual(d.coolingPoint, extras.anchors.cooling.pos, 'the cooling-haze plume starts at the exit panel');
    for (const key of WHEEL_KEYS) assert.deepEqual(d.wheels[key].hub, extras.wheels[key].hub);
});

// ── W4 contract fix: cockpit opening, race-rival ghost tint ─────────────
check('cockpit.opening starts aft of the design eye, steps <= 40 mm (FIA) round the front and ends on the centreline', () => {
    const opening = extras.cockpit.opening;
    const eyeZ = extras.eye.design[2];
    assert.ok(opening.length >= 25, `${opening.length} points`);
    assert.ok(opening[0][2] < eyeZ - 0.05, `first point z ${opening[0][2]} is not aft of the eye (z ${eyeZ}) by 5 cm`);
    assert.ok(opening[0][2] <= -0.16, `first point z ${opening[0][2]} (the R1 harness edge starts at -0.168)`);
    assert.equal(opening.at(-1)[0], 0, 'ends on the centreline');
    const maxStep = 0.040 * extras.gameScale + 0.0002;
    for (let i = 1; i < opening.length; i++) {
        assert.ok(opening[i][2] >= opening[i - 1][2] - 1e-9, `point ${i} runs aft`);
        const step = Math.hypot(opening[i][0] - opening[i - 1][0], opening[i][2] - opening[i - 1][2]);
        assert.ok(step <= maxStep, `plan step ${i}: ${((step / extras.gameScale) * 1000).toFixed(1)} mm`);
    }
    // the side run sits on the 200 mm opening side line (the R150 corner is capped there, like the tub mesh's rim edge)
    const side = 0.2 * extras.gameScale;
    assert.ok(opening.every((p) => p[0] <= side + 1e-4), `x <= ${side.toFixed(4)}`);
    assert.ok(opening.filter((p) => p[2] < eyeZ).every((p) => Math.abs(p[0] - side) < 1e-4), 'beside the helmet: on the side line');
});
const MACHADO = {
    protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
    deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
    tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
};
const VISIONS = ['normal', 'protan', 'deutan', 'tritan'];
/** sRGB hex -> OKLab under a vision type, as p26/validate_geom.py (Machado 2009 severity 1 on linear sRGB, clamped). */
function oklabOf(hex, vision) {
    let lin = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    if (vision !== 'normal') {
        lin = MACHADO[vision].map((row) => Math.min(1, Math.max(0, row[0] * lin[0] + row[1] * lin[1] + row[2] * lin[2])));
    }
    const [r, g, b] = lin;
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
/** p26/validate_geom.delta_e_ok: 100 x the OKLab distance under a vision type. */
function deltaEOk(a, b, vision) {
    const p = oklabOf(a, vision);
    const q = oklabOf(b, vision);
    return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
const ghostRival = extras.regions.ghosts.rival;
const ghostRows = extras.regions.rivals.flatMap((rival) => ['crown', 'prow'].flatMap((slot) => VISIONS.map((vision) => ({
    at: `${rival}.${slot} ${vision}`, de: deltaEOk(ghostRival, extras.regions.palettes[rival][slot], vision),
}))));
const ghostWorst = ghostRows.reduce((a, row) => (row.de < a.de ? row : a));
check(`race-rival ghost ${ghostRival}: dE(OKLab x100) >= 12 from every rival crown and prow in all four visions (worst ${ghostWorst.de.toFixed(1)}, ${ghostWorst.at}), OKLab L >= 0.70, chroma >= 0.10, >= 15 from the asphalt`, () => {
    assert.deepEqual(extras.regions.rivals, RIVALS);
    assert.equal(ghostRows.length, RIVALS.length * 2 * VISIONS.length);
    assert.ok(ghostWorst.de >= 12, `${ghostWorst.at}: ${ghostWorst.de.toFixed(2)}`);
    const [L, a, b] = oklabOf(ghostRival, 'normal');
    assert.ok(L >= 0.70 && Math.hypot(a, b) >= 0.10, `OKLab L ${L.toFixed(3)}, chroma ${Math.hypot(a, b).toFixed(3)}`);
    const asphalt = Math.min(...VISIONS.map((vision) => deltaEOk(ghostRival, '#3A3B3D', vision)));
    assert.ok(asphalt >= 15, `asphalt ${asphalt.toFixed(1)}`);
    // the gold official ghost is solo-only (errata E7): reported in the contract report, not gated
    assert.equal(extras.regions.ghosts.official, '#F2C14E');
});

// ── aero ────────────────────────────────────────────────────────────────
check('aero (car wave 5): parts 1..3 = fwFlapL / fwFlapR / rwFlap; fwFlapR carries explicit pivot / axis / straight = fwFlapL by its mirror rule (1e-4), mirror and mirrorRule kept', () => {
    const a = extras.aero;
    assert.deepEqual([a.fwFlapL.partId, a.fwFlapR.partId, a.rwFlap.partId], [1, 2, 3], 'the moving parts, consecutive from 1');
    const { pivot: lp, axis: la, straight } = a.fwFlapL;
    const r = a.fwFlapR;
    assert.ok(isVec3(r.pivot) && isVec3(r.axis) && Number.isFinite(r.straight), 'explicit pivot / axis / straight');
    const want = { pivot: [-lp[0], lp[1], lp[2]], axis: [la[0], -la[1], -la[2]] };
    for (const key of ['pivot', 'axis']) {
        r[key].forEach((v, k) => assert.ok(close(v, want[key][k], 1e-4), `fwFlapR.${key}[${k}] ${v} vs ${want[key][k]}`));
    }
    assert.ok(close(r.straight, straight, 1e-4), `fwFlapR.straight ${r.straight} vs ${straight}`);
    assert.equal(r.mirror, 'x');
    assert.match(r.mirrorRule, /pivot \(-x, y, z\), axis \(ax, -ay, -az\)/);
    for (const flap of [a.fwFlapL, r, a.rwFlap]) assert.ok(close(Math.hypot(...flap.axis), 1, 1e-3), `unit axis ${flap.axis}`);
    assert.ok(a.transitionS > 0, `transitionS ${a.transitionS}`);
});
check('aero sign rule: Straight Mode (each flap rotated by straight about its axis through its pivot) moves every trailing edge down', () => {
    const b = nodes.body;
    const c = colours.body;
    const rotate = (p, pivot, axis, angle) => new THREE.Vector3(...p).sub(new THREE.Vector3(...pivot))
        .applyAxisAngle(new THREE.Vector3(...axis).normalize(), angle).add(new THREE.Vector3(...pivot));
    const a = extras.aero;
    // the contract's own data for all three flaps (wave 5: fwFlapR is explicit; the check above ties it to the rule)
    const flaps = [a.fwFlapL, a.fwFlapR, a.rwFlap].map((flap) => [flap.partId, flap.pivot, flap.axis, flap.straight]);
    for (const [part, pivot, axis, angle] of flaps) {
        let minZ = Infinity;
        for (let i = 0; i < c.part.length; i++) if (c.part[i] === part) minZ = Math.min(minZ, b.positions[i * 3 + 2]);
        let dy = 0;
        let n = 0;
        for (let i = 0; i < c.part.length; i++) {
            if (c.part[i] !== part || b.positions[i * 3 + 2] > minZ + 0.01) continue;
            const p = [b.positions[i * 3], b.positions[i * 3 + 1], b.positions[i * 3 + 2]];
            dy += rotate(p, pivot, axis, angle).y - p[1];
            n++;
        }
        assert.ok(n > 0 && dy / n < -0.005, `part ${part}: trailing edge moves ${(dy / n * 1000).toFixed(1)} mm`);
    }
});

check('step 7 W2.5: the rear flap opens to about -0.45 rad (cars-08: -0.31 read as a 2-4 px band from the live chase) and stays inside RV-RW-PROFILES (-0.42); the controls are dark: tcam wheel and column, prow grips, no carbon box', () => {
    const { rwFlap, fwFlapL } = extras.aero;
    assert.ok(rwFlap.straight <= -0.4 && rwFlap.straight >= -0.45, `rwFlap.straight ${rwFlap.straight}`);
    assert.equal(fwFlapL.straight, -0.21, 'the front flaps keep their angle');
    const regions = new Set(colours.controls.region);
    const ids = extras.regions.ids;
    assert.deepEqual([...regions].sort((a, b) => a - b), [ids.prow, ids.tcam].sort((a, b) => a - b), `controls regions ${[...regions]}`);
});

// ── aero splits (car wave 5 review, 'flap seams') ───────────────────────
/**
 * Where a moving flap meets fixed geometry (the FW Primary Flap's Primary
 * Rotation Surfaces against the centre and tip portions, the RW Flap's Y 532.5
 * split against the fixed tips: C3.10.10 h, C3.11.7 a keep both fixed), a
 * flap vertex on a fixed vertex (< 1 mm) may move more than 2 mm in Straight
 * Mode only within the plane of a fixed face it touches (a split face normal
 * to the axis: the flap slides along it, never tears off the skin), and the
 * split faces of both sides (normal along the axis) carry open-air AO: in
 * Corner Mode they lie on each other and Cycles baked them ~0.02, so Straight
 * Mode showed a black crescent at every wing tip (p26/bake.py stage 4b).
 */
const SPLIT = Object.freeze({ coincident: 0.001, slide: 0.002, offPlane: 0.0005, capDot: 0.99, capAo: 0.25 });
check(`aero splits: flap vertices on fixed ones move > ${SPLIT.slide * 1000} mm only in the plane of a split face they touch; the split faces (both sides) carry AO >= ${SPLIT.capAo} at LOD0, LOD1 and LOD2`, () => {
    const a = extras.aero;
    const right = a.fwFlapR.pivot
        ? [a.fwFlapR.pivot, a.fwFlapR.axis]
        : [[-a.fwFlapL.pivot[0], a.fwFlapL.pivot[1], a.fwFlapL.pivot[2]], [a.fwFlapL.axis[0], -a.fwFlapL.axis[1], -a.fwFlapL.axis[2]]];
    const flaps = { 1: [a.fwFlapL.pivot, a.fwFlapL.axis, a.fwFlapL.straight], 2: [...right, a.fwFlapL.straight], 3: [a.rwFlap.pivot, a.rwFlap.axis, a.rwFlap.straight] };
    const rows = [];
    for (const name of [LOD0.find((n) => n === 'body'), 'body__lod1', 'body__lod2'].filter((n) => n && nodes[n])) {
        const b = nodes[name];
        const c = colours[name];
        const normal = b.geometry.getAttribute('normal');
        const normalMatrix = new THREE.Matrix3().getNormalMatrix(new THREE.Matrix4().multiplyMatrices(
            new THREE.Matrix4().copy(scene.getObjectByName('padok_car').matrixWorld).invert(), b.mesh.matrixWorld));
        const count = c.part.length;
        const N = new Float32Array(count * 3);
        const v = new THREE.Vector3();
        for (let i = 0; i < count; i++) {
            v.set(normal.getX(i), normal.getY(i), normal.getZ(i)).applyMatrix3(normalMatrix).normalize();
            N[i * 3] = v.x;
            N[i * 3 + 1] = v.y;
            N[i * 3 + 2] = v.z;
        }
        const P = b.positions;
        const moving = (i) => c.part[i] >= 1 && c.part[i] <= 3;
        // Fixed vertices hashed on a 2 mm grid.
        const cell = 0.002;
        const key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
        const grid = new Map();
        for (let i = 0; i < count; i++) {
            if (moving(i)) continue;
            const k = key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
            (grid.get(k) ?? grid.set(k, []).get(k)).push(i);
        }
        const touching = (i) => {
            const out = [];
            const [x, y, z] = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
            const [cx, cy, cz] = [Math.floor(x / cell), Math.floor(y / cell), Math.floor(z / cell)];
            for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
                for (const j of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
                    if (Math.hypot(P[j * 3] - x, P[j * 3 + 1] - y, P[j * 3 + 2] - z) < SPLIT.coincident) out.push(j);
                }
            }
            return out;
        };
        let onFixed = 0;
        let worstTear = 0;
        let capMin = Infinity;
        let caps = 0;
        for (let i = 0; i < count; i++) {
            if (!moving(i)) continue;
            const fixed = touching(i);
            if (!fixed.length) continue;
            onFixed++;
            const [pivot, axis, angle] = flaps[c.part[i]];
            const k = new THREE.Vector3(...axis).normalize();
            const p = new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
            const d = p.clone().sub(new THREE.Vector3(...pivot)).applyAxisAngle(k, angle).add(new THREE.Vector3(...pivot)).sub(p);
            const inPlane = fixed.some((j) => Math.abs(d.x * N[j * 3] + d.y * N[j * 3 + 1] + d.z * N[j * 3 + 2]) <= SPLIT.offPlane);
            if (!inPlane) worstTear = Math.max(worstTear, d.length());
            // The split faces: this flap vertex's own (normal along the axis) and the fixed ones it lies on.
            const isCap = (j) => Math.abs(N[j * 3] * k.x + N[j * 3 + 1] * k.y + N[j * 3 + 2] * k.z) >= SPLIT.capDot;
            for (const j of [i, ...fixed]) {
                if (isCap(j)) {
                    caps++;
                    capMin = Math.min(capMin, c.ao[j]);
                }
            }
        }
        rows.push(`${name}: ${onFixed} flap vertices on fixed ones, tear ${(worstTear * 1000).toFixed(1)} mm, ${caps} split-face vertices AO >= ${capMin.toFixed(3)}`);
        assert.ok(onFixed > 0, `${name}: no flap vertex on fixed geometry (the splits are gone?)`);
        assert.ok(worstTear <= SPLIT.slide, `${name}: a flap vertex on fixed geometry moves ${(worstTear * 1000).toFixed(1)} mm out of every split face it touches`);
        assert.ok(caps > 0 && capMin >= SPLIT.capAo, `${name}: split faces AO ${capMin.toFixed(3)} (< ${SPLIT.capAo}: dark in Straight Mode)`);
    }
    console.log(`  ${rows.join('; ')}`);
});

// ── car wave 5 / step 5: camera anchors, the halo column, the halo lacquer ──
const CAMS = ['tcam', 'pos1', 'noseL', 'noseR', 'rear'];
const CAMS_RULE = 'pos = lens centre (the pod\'s front face), dir = optical axis (body frame), fovDeg = horizontal field of view';
check(`anchors.cams (errata E33): ${CAMS.join(', ')}, each a unit body-frame direction and a horizontal fovDeg; camsRule states it`, () => {
    const cams = extras.anchors.cams;
    assert.deepEqual(Object.keys(cams).sort(), [...CAMS].sort());
    for (const name of CAMS) {
        const cam = cams[name];
        assert.ok(isVec3(cam.pos) && isVec3(cam.dir), name);
        assert.ok(close(Math.hypot(...cam.dir), 1, 1e-3), `${name}.dir is not unit: ${cam.dir}`);
        assert.ok(Number.isFinite(cam.fovDeg) && cam.fovDeg > 20 && cam.fovDeg < 120, `${name}.fovDeg ${cam.fovDeg}`);
    }
    assert.ok(cams.rear.dir[2] < -0.99 && CAMS.filter((name) => name !== 'rear').every((name) => cams[name].dir[2] > 0.99), 'rear looks back, the rest forward');
    assert.equal(cams.noseL.pos[0], -cams.noseR.pos[0], 'nose cameras mirror in x');
    assert.equal(extras.anchors.camsRule, CAMS_RULE);
});

/** Triangles of a baked node: corners, centroid, unit normal (winding), bounds, first vertex and position keys (0.01 mm). */
function trianglesOfNode(b) {
    const idx = b.index ?? [...Array(b.positions.length / 3).keys()];
    const out = [];
    for (let t = 0; t < idx.length; t += 3) {
        const p = [0, 1, 2].map((k) => [b.positions[idx[t + k] * 3], b.positions[idx[t + k] * 3 + 1], b.positions[idx[t + k] * 3 + 2]]);
        const e1 = p[1].map((v, k) => v - p[0][k]);
        const e2 = p[2].map((v, k) => v - p[0][k]);
        const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        const length = Math.hypot(...n) || 1;
        out.push({
            p,
            vertex: idx[t],
            normal: n.map((v) => v / length),
            centroid: [0, 1, 2].map((k) => (p[0][k] + p[1][k] + p[2][k]) / 3),
            min: [0, 1, 2].map((k) => Math.min(p[0][k], p[1][k], p[2][k])),
            max: [0, 1, 2].map((k) => Math.max(p[0][k], p[1][k], p[2][k])),
            keys: p.map((q) => q.map((v) => Math.round(v * 1e5)).join(',')),
        });
    }
    return out;
}
/** Connected shells (triangles welded by position), each with its bounds and its triangles. */
function shellsOf(triangles) {
    const parent = new Map();
    const find = (k) => {
        while (parent.get(k) !== k) {
            parent.set(k, parent.get(parent.get(k)));
            k = parent.get(k);
        }
        return k;
    };
    for (const t of triangles) for (const k of t.keys) if (!parent.has(k)) parent.set(k, k);
    for (const t of triangles) for (const k of t.keys.slice(1)) parent.set(find(k), find(t.keys[0]));
    const shells = new Map();
    for (const t of triangles) {
        const root = find(t.keys[0]);
        const s = shells.get(root) ?? { triangles: 0, members: [], min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
        s.triangles++;
        s.members.push(t);
        for (let k = 0; k < 3; k++) {
            s.min[k] = Math.min(s.min[k], t.min[k]);
            s.max[k] = Math.max(s.max[k], t.max[k]);
        }
        shells.set(root, s);
    }
    return [...shells.values()];
}
const pillarTriangles = trianglesOfNode(nodes.halo_pillar);
const pillarShells = shellsOf(pillarTriangles);
/** The pillar shell: the one that reaches up to the junction (haloFit.pillarShellTriangles' choice, checked below). */
const pillarShell = pillarShells.reduce((a, b) => (b.max[1] > a.max[1] ? b : a));
/**
 * The halo pillar's footprint on the nose (body frame; cockpit-framing-selftest PILLAR_FOOTPRINT): the nose skin
 * stays under skinTop there (its crown is at 0.594).
 */
const PILLAR_FOOTPRINT = { halfWidth: 0.03, fromZ: 0.4, toZ: 0.7, skinTop: 0.597 };
check('halo_pillar (errata E35) = the pillar, the plinth boot and the position-1 pod (three closed shells; the pod round cams.pos1, its lens on its front face; boot and pod chassis: prow, no flag); no body triangle stands above the nose skin in the pillar\'s footprint', () => {
    const pos1 = extras.anchors.cams.pos1.pos;
    const shells = pillarShells;
    assert.equal(shells.length, 3, `halo_pillar shells: ${JSON.stringify(shells.map(({ triangles, min, max }) => ({ triangles, min, max })))}`);
    const size = (s) => s.max.map((v, k) => v - s.min[k]);
    const contains = (s, p, tol) => p.every((v, k) => v >= s.min[k] - tol && v <= s.max[k] + tol);
    const pillar = pillarShell;
    assert.ok(pillar.max[1] > 0.75, 'the pillar reaches up to the junction (y > 0.75)');
    const pods = shells.filter((s) => s !== pillar && contains(s, pos1, 0.001) && size(s).every((v) => v < 0.05));
    assert.equal(pods.length, 1, 'one small shell round cams.pos1');
    const [pod] = pods;
    assert.ok(close(pod.max[2], pos1[2], 0.001), `cams.pos1 z ${pos1[2]} on the pod's front face (${pod.max[2].toFixed(4)})`);
    assert.ok(close((pod.min[0] + pod.max[0]) / 2, 0, 0.0005) && close(pos1[0], 0, 1e-9), 'pod and lens on the centreline');
    const [boot] = shells.filter((s) => s !== pillar && s !== pod);
    const { halfWidth, fromZ, toZ, skinTop } = PILLAR_FOOTPRINT;
    assert.ok(boot.min[2] > fromZ && boot.max[2] < toZ && boot.max[0] < halfWidth && boot.min[0] > -halfWidth && boot.max[1] < pillar.max[1]
        && boot.max[1] > skinTop, `the boot at the pillar's foot: ${JSON.stringify({ min: boot.min, max: boot.max })}`);
    const c = colours.halo_pillar;
    for (const [name, shell] of [['boot', boot], ['pod', pod]]) {
        const ids = new Set(shell.members.map((t) => `${c.region[t.vertex]}/${c.flag[t.vertex]}`));
        assert.deepEqual([...ids], [`${extras.regions.ids.prow}/0`], `${name}: region / flag ${[...ids]} (chassis: prow, no flag)`);
    }
    const inFootprint = (t) => Math.abs(t.centroid[0]) < halfWidth && t.centroid[2] > fromZ && t.centroid[2] < toZ;
    const standing = trianglesOfNode(nodes.body).filter((t) => inFootprint(t) && t.max[1] > skinTop);
    assert.equal(standing.length, 0, `${standing.length} body triangles stand above the nose skin in the pillar's footprint`);
    // the halo-tube tooling (haloFit.classifyHaloNodes, pack/halo-tubes.mjs) scores this very shell
    const soup = new Float32Array(pillarTriangles.flatMap((t) => t.p.flat()));
    assert.equal(pillarShellTriangles(soup).length / 9, pillar.triangles, 'haloFit.pillarShellTriangles picks the pillar shell');
    assert.equal(pillar.triangles, extras.halo.fit.pillarTriangles, 'the packer scored the pillar shell (halo.fit.pillarTriangles)');
    console.log(`    halo_pillar: pillar ${pillar.triangles}, boot ${boot.triangles}, pod ${pod.triangles} triangles`);
});

/**
 * Step 5 (errata E40, plan D2): the halo lacquer. The colour each shipped livery's halo showed in padok-car.glb
 * 3181bfb0, where the hoop and the pillar carried region 1 (prow): slot 8 must keep it hex-equal on every livery.
 */
const HALO_COLOUR_3181BFB0 = Object.freeze({
    padok: '#203F8F', slanchogled: '#8A5A2E', lazur: '#00BCF8', lavandula: '#D9C6EC', pirin: '#5A6472', dunav: '#005CF0',
});
const HALO_LACQUER = Object.freeze({ rough: 0.35, clearcoat: 1.0, cc_rough: 0.10 });
/**
 * p26/parts/halo.py LACQUER_SATIN_*: body-frame normal y below downY, or the face looks at the design eye within
 * acos(eyeCos) from ahead of it (centroid z > the eye's; step 5 review: the rear hoop behind the head stays gloss).
 * tolerance: the normal terms; aheadTolerance (m): the centroid against the eye plane, for the packed geometry.
 */
const HALO_SATIN = Object.freeze({ downY: -0.3, eyeCos: 0.5, tolerance: 0.05, aheadTolerance: 0.002 });
check('halo lacquer (E40): regions.ids.halo = 8 (the last slot), finish_slot.halo = rough 0.35 / clear coat 1.0 at 0.10, every palette\'s halo = its colour in 3181bfb0', () => {
    const r = extras.regions;
    assert.equal(r.ids.halo, 8);
    assert.equal(Math.max(...Object.values(r.ids)), 8, 'halo is the last region id');
    assert.deepEqual(r.finish_slot.halo, HALO_LACQUER);
    assert.deepEqual(Object.fromEntries(Object.keys(HALO_COLOUR_3181BFB0).map((key) => [key, r.palettes[key].halo])), HALO_COLOUR_3181BFB0);
});
check('halo region (E40): id 8 on every halo triangle and on the pillar shell of halo_pillar, nowhere else (car.js haloPillarViews splits the \'ghost\' column on it: shell translucent, boot + pod opaque)', () => {
    const c = colours.halo;
    assert.ok(c.region.every((id) => id === 8), `halo regions ${[...new Set(c.region)]}`);
    const p = colours.halo_pillar;
    const inShell = new Set(pillarShell.members);
    for (const t of pillarTriangles) {
        assert.equal(p.region[t.vertex] === 8, inShell.has(t), `halo_pillar triangle at ${t.centroid.map((v) => v.toFixed(3))}: region ${p.region[t.vertex]}`);
    }
    for (const [name, other] of Object.entries(colours)) {
        if (name === 'halo' || name === 'halo_pillar' || extras.nodes.hubLocal[name]) continue;
        assert.ok(!other.region.includes(8), `${name} carries region 8`);
    }
});
check(`halo satin (E40): flag 4 exactly on the halo / pillar-shell triangles whose body-frame normal looks down (y < ${HALO_SATIN.downY}) or at the design eye within 60° from ahead of it (±${HALO_SATIN.tolerance}, ±${HALO_SATIN.aheadTolerance * 1000} mm for the packed geometry), flag 0 elsewhere; the rear hoop that faces the eye from behind stays gloss`, () => {
    const eye = extras.eye.design;
    const { downY, eyeCos, tolerance, aheadTolerance } = HALO_SATIN;
    const rows = [];
    let behindGloss = 0;
    for (const [name, triangles] of [['halo', trianglesOfNode(nodes.halo)], ['pillar shell', pillarShell.members]]) {
        const c = name === 'halo' ? colours.halo : colours.halo_pillar;
        let satin = 0;
        let wrong = 0;
        let first = '';
        for (const t of triangles) {
            const toEye = eye.map((v, k) => v - t.centroid[k]);
            const length = Math.hypot(...toEye);
            const facing = (t.normal[0] * toEye[0] + t.normal[1] * toEye[1] + t.normal[2] * toEye[2]) / length;
            const flag = c.flag[t.vertex];
            const surelyAhead = t.centroid[2] > eye[2] + aheadTolerance;
            const maybeAhead = t.centroid[2] > eye[2] - aheadTolerance;
            const surelySatin = t.normal[1] < downY - tolerance || (facing > eyeCos + tolerance && surelyAhead);
            const maybeSatin = t.normal[1] < downY + tolerance || (facing > eyeCos - tolerance && maybeAhead);
            const ok = flag === 4 ? maybeSatin : flag === 0 && !surelySatin;
            satin += flag === 4 ? 1 : 0;
            behindGloss += flag === 0 && facing > eyeCos + tolerance && !maybeAhead ? 1 : 0;
            if (!ok) {
                wrong++;
                first ||= `flag ${flag} at ${t.centroid.map((v) => v.toFixed(3))}, normal y ${t.normal[1].toFixed(3)}, eye ${facing.toFixed(3)}`;
            }
        }
        assert.equal(wrong, 0, `${name}: ${wrong} triangles break the rule (first: ${first})`);
        assert.ok(satin > 0 && satin < triangles.length, `${name}: ${satin} of ${triangles.length} satin`);
        rows.push(`${name} ${satin} / ${triangles.length} satin`);
    }
    assert.ok(behindGloss > 0, 'no eye-facing face behind the eye is gloss: the ahead-of-the-eye limit no longer bites');
    console.log(`    ${rows.join(', ')}; eye-facing from behind, gloss: ${behindGloss}`);
});

/**
 * Step 5 (errata E42): the skin the 'hidden' halo column bares. Every vertex of `body` / `halo` that lies inside a
 * halo_pillar shell (2-ray parity, nudged FOOTPRINT.nudge along its normal: above the packed 14-bit position grid)
 * must carry about the AO of the skin round it (its triangle-neighbours outside the shells, per connected footprint):
 * no contact-shade stain where the boot stood (the generator's bake stage 6b).
 */
const FOOTPRINT = Object.freeze({ nudge: 0.001, tolerance: 0.1 });
const INSIDE_DIRS = [[0.5774, 0.6547, 0.488], [-0.7071, 0.1924, 0.6804]];
/** Ray-triangle (Moller-Trumbore) crossings of a ray from o along d with a triangle list. */
function crossings(o, d, triangles) {
    let hits = 0;
    for (const { p } of triangles) {
        const e1 = [0, 1, 2].map((k) => p[1][k] - p[0][k]);
        const e2 = [0, 1, 2].map((k) => p[2][k] - p[0][k]);
        const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
        const a = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
        if (Math.abs(a) < 1e-14) continue;
        const f = 1 / a;
        const sv = [0, 1, 2].map((k) => o[k] - p[0][k]);
        const u = f * (sv[0] * h[0] + sv[1] * h[1] + sv[2] * h[2]);
        if (u < 0 || u > 1) continue;
        const q = [sv[1] * e1[2] - sv[2] * e1[1], sv[2] * e1[0] - sv[0] * e1[2], sv[0] * e1[1] - sv[1] * e1[0]];
        const v = f * (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]);
        if (v < 0 || u + v > 1) continue;
        if (f * (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) > 0) hits++;
    }
    return hits;
}
/** The node's unit vertex normals in the padok_car frame (the mesh's world rotation applied, dequantized). */
function decodedNormals(name) {
    const { mesh } = nodes[name];
    const normal = mesh.geometry.getAttribute('normal');
    const base = new THREE.Matrix4().copy(scene.getObjectByName('padok_car').matrixWorld).invert();
    const matrix = new THREE.Matrix3().getNormalMatrix(new THREE.Matrix4().multiplyMatrices(base, mesh.matrixWorld));
    const out = new Float32Array(normal.count * 3);
    const n = new THREE.Vector3();
    for (let i = 0; i < normal.count; i++) {
        n.set(normal.getX(i), normal.getY(i), normal.getZ(i)).applyMatrix3(matrix).normalize();
        out[i * 3] = n.x;
        out[i * 3 + 1] = n.y;
        out[i * 3 + 2] = n.z;
    }
    return out;
}
/** Per node: {footprint vertex count, components: [{vertices, ring, ringMean, min, max}]}. */
function haloFootprint(name) {
    const b = nodes[name];
    const ao = colours[name].ao;
    const normals = decodedNormals(name);
    const lo = pillarShells.reduce((a, s) => a.map((v, k) => Math.min(v, s.min[k])), [Infinity, Infinity, Infinity]);
    const hi = pillarShells.reduce((a, s) => a.map((v, k) => Math.max(v, s.max[k])), [-Infinity, -Infinity, -Infinity]);
    const count = b.positions.length / 3;
    const inside = new Uint8Array(count);
    for (let v = 0; v < count; v++) {
        const o = [0, 1, 2].map((k) => b.positions[v * 3 + k] + FOOTPRINT.nudge * normals[v * 3 + k]);
        if (o.some((x, k) => x < lo[k] - 0.002 || x > hi[k] + 0.002)) continue;
        inside[v] = INSIDE_DIRS.every((d) => crossings(o, d, pillarTriangles) % 2 === 1) ? 1 : 0;
    }
    const idx = b.index ?? [...Array(count).keys()];
    // components by position (vertex copies split at attribute seams weld), joined through triangle edges
    const key = (v) => [0, 1, 2].map((k) => Math.round(b.positions[v * 3 + k] * 1e5)).join(',');
    const parent = new Map();
    const find = (k) => {
        while (parent.get(k) !== k) k = parent.get(k);
        return k;
    };
    for (let v = 0; v < count; v++) if (inside[v]) parent.set(key(v), key(v));
    for (let t = 0; t < idx.length; t += 3) {
        const f = [idx[t], idx[t + 1], idx[t + 2]].filter((v) => inside[v]);
        for (let k = 1; k < f.length; k++) parent.set(find(key(f[k])), find(key(f[0])));
    }
    const comps = new Map();
    for (let t = 0; t < idx.length; t += 3) {
        const tri = [idx[t], idx[t + 1], idx[t + 2]];
        const f = tri.filter((v) => inside[v]);
        if (f.length === 0) continue;
        const root = find(key(f[0]));
        const c = comps.get(root) ?? { vertices: new Set(), ring: new Map() };
        f.forEach((v) => c.vertices.add(v));
        tri.filter((v) => !inside[v]).forEach((v) => c.ring.set(key(v), ao[v]));
        comps.set(root, c);
    }
    return {
        vertices: inside.reduce((a, v) => a + v, 0),
        components: [...comps.values()].map((c) => {
            const ring = [...c.ring.values()];
            const values = [...c.vertices].map((v) => ao[v]);
            return { vertices: c.vertices.size, ring: ring.length, ringMean: ring.reduce((a, v) => a + v, 0) / Math.max(ring.length, 1),
                min: Math.min(...values), max: Math.max(...values) };
        }),
    };
}
check(`halo footprint (E42): the body skin and the hoop under halo_pillar carry the AO of the skin round them (±${FOOTPRINT.tolerance}): 'hidden' bares no contact-shade stain`, () => {
    const rows = [];
    for (const name of ['body', 'halo']) {
        const f = haloFootprint(name);
        assert.ok(f.vertices > 0 && f.components.length > 0, `${name}: no vertex under halo_pillar found (the check no longer bites)`);
        for (const c of f.components) {
            assert.ok(c.ring > 0, `${name}: a footprint without a visible ring`);
            assert.ok(c.min >= c.ringMean - FOOTPRINT.tolerance && c.max <= c.ringMean + FOOTPRINT.tolerance,
                `${name}: footprint AO ${c.min.toFixed(3)}..${c.max.toFixed(3)} against its ring ${c.ringMean.toFixed(3)} (${c.vertices} vertices)`);
            rows.push(`${name} ${c.vertices} vertices at ${c.min.toFixed(3)}..${c.max.toFixed(3)} (ring ${c.ringMean.toFixed(3)})`);
        }
    }
    console.log(`    ${rows.join('; ')}`);
});

// ── pack.mjs --pov-from guard (step 7 W2.5 review) ──────────────────────
/**
 * A minimal generator build for the guard: one triangle per mesh, the raw export's node graph (a hidden `controls`,
 * a tyre under its wheel empty, a LOD1 body), the body's vertex colours (R = the baked AO) and the report / extras /
 * design fields the POV harness reads. `edit` changes the spec before it is packed into a GLB.
 */
function miniBuild(edit = () => {}) {
    const triangle = (x) => [x, 0, 0, x + 0.1, 0, 0, x, 0.1, 0];
    const spec = {
        positions: { body: triangle(0), controls: triangle(1), wheel_fl_tyre: triangle(2), body__lod1: triangle(3) },
        colors: { body: [0.9, 0.5, 0.25, 0.25, 0.8, 0.5, 0.25, 0.25, 0.7, 0.5, 0.25, 0.25] },
        nodes: [
            { name: 'padok_car', children: [1, 2, 3, 5] },
            { name: 'body', mesh: 0 },
            { name: 'controls', mesh: 1 },
            { name: 'wheel_fl', translation: [0.65, 0.3, 1.23], children: [4] },
            { name: 'wheel_fl_tyre', mesh: 2 },
            { name: 'body__lod1', mesh: 3 },
        ],
        report: { frame: { s_per_mm: 0.000849136, x_mid_mm: 1440.451, theta_rad: 0.01544, ground_Z_front: -47.5, game_scale: 0.849136, game_length_m: 4.60067 } },
        extras: {
            eye: { design: [0, 0.6592, -0.083], helmetAnchor: [0, 0.6432, -0.131] },
            helmet: { anchor: [0, 0.6432, -0.131], radii: [0.106, 0.116, 0.125] },
            cockpit: { opening: [[0.1698, 0.6775, -0.1676], [0, 0.5944, 0.4001]], floorY: 0.4 },
            wheels: { fl: { hub: [0.65, 0.3, 1.23], radius: 0.3 } },
            nodes: { lod0: ['body', 'controls', 'wheel_fl_tyre'], lod1: ['body__lod1'], onboardHidden: ['controls'], wheels: { fl: 'wheel_fl' }, hubLocal: { wheel_fl_tyre: 'fl' } },
            aero: { rwFlap: { straight: -0.42 } },
            onboard: { haloDepth: [0.166, 0.686] },
            halo: { tubes: { full: [] } },
        },
        design: { cockpit: { helmet: { eye: [1550, 0, 705] }, opening_inner_edge: { front_X: 980 } }, front_wing: { endplate: { Y: 900, lean_out_deg: 0 } } },
    };
    edit(spec);
    const order = Object.keys(spec.positions);
    const views = [];
    const accessors = [];
    const chunks = [];
    let offset = 0;
    const append = (data, accessor) => {
        views.push({ buffer: 0, byteOffset: offset, byteLength: data.length });
        accessors.push({ ...accessor, bufferView: views.length - 1 });
        chunks.push(data);
        offset += data.length;
    };
    const meshes = order.map((name) => {
        append(Buffer.from(new Float32Array(spec.positions[name]).buffer), { componentType: 5126, count: 3, type: 'VEC3' });
        append(Buffer.from(new Uint16Array([0, 1, 2, 0]).buffer), { componentType: 5123, count: 3, type: 'SCALAR' });
        const attributes = { POSITION: accessors.length - 2 };
        const indices = accessors.length - 1;
        if (spec.colors[name]) {
            append(Buffer.from(new Float32Array(spec.colors[name]).buffer), { componentType: 5126, count: 3, type: 'VEC4' });
            attributes.COLOR_0 = accessors.length - 1;
        }
        return { name, primitives: [{ attributes, indices }] };
    });
    const gltf = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: spec.nodes, meshes, accessors, bufferViews: views, buffers: [{ byteLength: offset }] };
    return { report: spec.report, extras: spec.extras, design: spec.design, raw: buildGlb(gltf, Buffer.concat(chunks)) };
}
/** Edits the POV harness never draws into its depth / coverage passes: each must let the carry-over through. */
const POV_GUARD_ALLOWED = {
    'an onboard-hidden node the harness hides too (controls)': (s) => { s.positions.controls[0] += 0.01; },
    'a LOD1 node': (s) => { s.positions.body__lod1[0] += 0.01; },
    'an aero angle': (s) => { s.extras.aero.rwFlap.straight = -0.45; },
    "a visible node's vertex colours (the AO re-bake)": (s) => { s.colors.body[0] = 0.4; },
};
/** Edits of something the POV harness (or the engine's onboard view) reads: each must refuse it. */
const POV_GUARD_REFUSED = {
    'a visible vertex': (s) => { s.positions.body[4] += 0.001; },
    "a wheel empty (the tyre's hub)": (s) => { s.nodes[3].translation = [0.651, 0.3, 1.23]; },
    'the root transform': (s) => { s.nodes[0].scale = [1.001, 1.001, 1.001]; },
    'a visible node newly hidden': (s) => { s.extras.nodes.onboardHidden = ['controls', 'body']; },
    'a hidden node shown': (s) => { s.extras.nodes.onboardHidden = []; },
    'a visible node dropped from the export and nodes.lod0': (s) => { delete s.nodes[4].mesh; s.extras.nodes.lod0 = ['body', 'controls']; },
    'extras.wheels': (s) => { s.extras.wheels.fl.hub[2] += 0.001; },
    'nodes.hubLocal': (s) => { s.extras.nodes.hubLocal.wheel_fl_tyre = 'fr'; },
    'the cockpit floor': (s) => { s.extras.cockpit.floorY = 0.41; },
    'the frame': (s) => { s.report.frame.x_mid_mm += 1; },
    'the FW endplate (design)': (s) => { s.design.front_wing.endplate.Y = 901; },
};
check(`pack.mjs --pov-from: carried POV numbers pass only while the POV harness would draw the reference view (synthetic builds: ${Object.keys(POV_GUARD_REFUSED).length + 1} refused edits, `
    + `${Object.keys(POV_GUARD_ALLOWED).length} let through, the reference GLB must be that build's pack)`, () => {
    const ref = miniBuild();
    assert.deepEqual(povInputDrift(miniBuild(), ref), []);
    for (const [what, edit] of Object.entries(POV_GUARD_ALLOWED)) {
        assert.deepEqual(povInputDrift(miniBuild(edit), ref), [], `${what}: must not block the carry-over`);
    }
    assert.deepEqual(povInputDrift(miniBuild((s) => Object.values(POV_GUARD_ALLOWED).forEach((edit) => edit(s))), ref), [], 'all of them at once');
    for (const [what, edit] of Object.entries(POV_GUARD_REFUSED)) {
        assert.ok(povInputDrift(miniBuild(edit), ref).length > 0, `${what}: the guard let it through`);
    }
    // A node both contracts list as onboard-hidden but the harness draws (POV_HIDDEN) still counts as visible.
    const bodyListedHidden = (s) => { s.extras.nodes.onboardHidden = ['controls', 'body']; };
    assert.ok(POV_HIDDEN.includes('controls') && !POV_HIDDEN.includes('body'));
    assert.ok(povInputDrift(miniBuild((s) => { bodyListedHidden(s); s.positions.body[4] += 0.001; }), miniBuild(bodyListedHidden)).length > 0,
        'a node the harness draws: its geometry is compared although both contracts list it as onboard-hidden');
    assert.throws(() => povInputDrift(miniBuild((s) => { s.extras.nodes.lod0 = ['body', 'controls']; }), ref), /does not list the export's LOD0 meshes/);
    // Provenance: the reference GLB's contract = ref's extras_draft + what the packer adds (-0 reads as 0 after JSON).
    const fit = { full: { iou: 0.89 } };
    const packedOf = (b) => ({ ...JSON.parse(JSON.stringify(b.extras)), onboard: { ...b.extras.onboard, ...Object.fromEntries(POV_KEYS.map((key) => [key, 1])) },
        halo: { ...b.extras.halo, fit }, licence: 'licence', copyright: 'copyright' });
    assert.deepEqual(contractDrift(packedOf(miniBuild((s) => { s.extras.eye.design[0] = -0; })), ref, fit), []);
    assert.deepEqual(contractDrift(packedOf(miniBuild((s) => { s.extras.aero.rwFlap.straight = -0.31; })), ref, fit), ['aero']);
    assert.deepEqual(contractDrift(packedOf(ref), ref, { full: { iou: 0.5 } }), ['halo.fit']);
    assert.ok(sameData(new Float64Array([0, 1]), new Float64Array([-0, 1])) && !sameData([1, 2], [1, 2, 3]) && !sameData({ a: 1 }, { a: 1, b: 2 }));
});

// ── opt-in: the shipped GLB is reproducible from the tree ───────────────
const repackAt = process.argv.indexOf('--repack');
if (repackAt >= 0) {
    const build = process.argv[repackAt + 1];
    assert.ok(build && !build.startsWith('--'), 'usage: --repack <build dir> [--pov <pov_metrics.json>]');
    const argAfter = (flag) => (process.argv.indexOf(flag) >= 0 ? process.argv[process.argv.indexOf(flag) + 1] : null);
    const povFrom = argAfter('--pov-from');
    const pov = argAfter('--pov') ?? join(build, 'pov_r1', 'pov_metrics.json');
    const povArgs = povFrom ? ['--pov-from', resolve(povFrom), '--pov-ref-build', resolve(argAfter('--pov-ref-build') ?? '')] : ['--pov', resolve(pov)];
    assert.ok(existsSync(join(build, 'raw.glb')) && existsSync(povFrom ?? pov), `--repack needs ${join(build, 'raw.glb')} and ${povFrom ?? pov}`);
    const work = mkdtempSync(join(tmpdir(), 'padok-repack-'));
    try {
        check(`a repack of ${build} reproduces the shipped padok-car.glb byte for byte (sha256 ${PADOK_CAR_GLB.version}…)`, () => {
            const out = join(work, 'padok-car.glb');
            const pack = fileURLToPath(new URL('./car/pack.mjs', import.meta.url));
            try {
                execFileSync(process.execPath, [pack, '--build', resolve(build), ...povArgs, '--work', join(work, 'pack'), '--out', out], {
                    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
                });
            } catch (error) {
                assert.fail(`pack.mjs failed: ${String(error.stderr || error.message).trim().split('\n').slice(-6).join('\n')}`);
            }
            const repacked = readFileSync(out);
            const sha = createHash('sha256').update(repacked).digest('hex');
            assert.equal(sha, PADOK_CAR_GLB.sha256, `repack ${sha.slice(0, VERSION_HEX_LENGTH)} (${repacked.length} B) != shipped ${PADOK_CAR_GLB.version} `
                + '(did haloOccluders.js / haloFit.js / car-webp.mjs / pack/*.mjs change? then repack, re-sync and review the GLB delta)');
        });
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

console.log(`\ncar contract: ${checks} checks passed (${PADOK_CAR_GLB.url}, ${bytes.length} B).`);
