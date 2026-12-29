// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Padok P26 packer (spec 5.3 steps 7-10, wave 3): a gated generator build -> the shipped
 * public/game-models/padok-car.glb.
 *
 *   node scripts/game/car/pack.mjs --build <B> (--pov <B>/pov_r1/pov_metrics.json | --pov-from <packed glb> --pov-ref-build <ref build>)
 *        [--out public/game-models/padok-car.glb] [--work <dir>] [--vt 14] [--kv] [--measure] [--twin-of <B0>]
 *
 * B is a FULL build folder of scripts/game/car/build_car.py (raw.glb, report.json, marks_atlas.png): the build must
 * have exited clean (report.status ok, every GLB check, validator 0 FAIL). Steps, all deterministic (no clocks, no
 * paths in the output):
 *   1. extras.padok = report.extras_draft (the generator's contract data, game frame) + the halo tubes' shadow score
 *      against the exported halo (pack/halo-tubes.mjs) + the POV-measured onboard depths, rigidDepth band and framing
 *      constants (--pov: the R1 framing run of scripts/game/car/pov/run.mjs; its metrics.json gives the matrix depths
 *      per head yaw) + licence; asset.copyright. Injected on the root node `padok_car` BEFORE gltfpack, which keeps
 *      it (-ke).
 *   2. The marks atlas (PNG) bound to `padok_paint` as its baseColorTexture (clamped, mipmapped): the material carries
 *      the atlas the engine samples, and gltfpack keeps TEXCOORD_0 only on primitives whose material samples a texture.
 *   3. gltfpack 1.2 -cc -kn -km -ke -vn 12 -vp 14 -vt <vt>: meshopt (EXT_meshopt_compression, never -ce khr: three
 *      r180 reads only the EXT name) + KHR_mesh_quantization. TEXCOORD_0 is quantized to normalized 14-bit integers
 *      and the dequantization lives ONLY in a KHR_texture_transform on the material's textures (padok_paint's atlas;
 *      GLTFLoader applies it to the map as offset / repeat). No -kv: it would keep the UVs of the textureless
 *      materials, which then decode to 0-0.25 in every loader (no texture carries their transform; W3 panel).
 *   3b. mirror_glass gets its export UVs back as a plain FLOAT VEC2 accessor (restoreMirrorGlassUvs): 0-1 per glass
 *      for any loader (spec 3.2), nothing for the engine to rescale.
 *   4. scripts/game/car-webp.mjs: the atlas re-encoded as lossless WebP (EXT_texture_webp), bytes checked exact.
 *   5. Size gate (design budgets.glb_bytes_max), sha256, the ?v= value (scripts/game/sync-car-contract.mjs writes it
 *      into resources/js/game/carContract.generated.js).
 * --measure also packs every (vt 12 / 14) x (kv on / off) variant into <work> and reports sizes and the UV error of the
 * mark faces (atlas pixels): the SDF edge moves by that much.
 *
 * --pov-from <packed glb> --pov-ref-build <B0> (step 7 W2.5) instead of --pov: carry the POV-measured onboard fields
 * (povDepths: road / car depths, rigidDepth, the per-yaw matrix, the framing) over from an earlier packed GLB when a
 * repack leaves the POV harness's view unchanged. The packer refuses unless
 *   (a) that GLB is the pack of B0 (contractDrift): its extras.padok is B0's extras_draft field for field, apart from
 *       what the packer adds (onboard's POV fields, licence, copyright), and its halo.fit is the score of B0's export;
 *   (b) every input the POV harness reads from a build is B0's (povInputDrift): the frame; the design points it
 *       measures from (cockpit.helmet.eye, cockpit.opening_inner_edge, front_wing.endplate); the contract's eye,
 *       helmet, cockpit opening and floor and wheels (extras.wheels, nodes.wheels, nodes.hubLocal) and its node lists
 *       nodes.lod0 and nodes.onboardHidden; the onboard-visible LOD0 set (the export's LOD0 meshes minus the
 *       onboardHidden nodes the harness also hides in that view, POV_HIDDEN; nodes.lod0 must list exactly those
 *       meshes); and per visible node its transform chain to the root (the wheel empties carry the tyres' hubs) and
 *       its primitives' mode, positions and indices.
 * Everything else may change (normals, colours, UVs, materials, onboard-hidden nodes, LOD1 / LOD2, the aero angles):
 * the harness draws none of it into its depth and coverage passes (it shades with its own preview materials, at rest).
 * Why: the POV numbers are a property of that view alone, a full POV run is a long GPU job, and a repack that leaves
 * the view alone must not move the boot's onboard numbers either.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendBufferView, buildGlb, nodeIndex, parseGlb, readAccessor } from './pack/glb.mjs';
import { haloClasses, scoreHaloTubes } from './pack/halo-tubes.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const GLTFPACK = join(REPO, 'node_modules/gltfpack/cli.js');
const CAR_WEBP = join(REPO, 'scripts/game/car-webp.mjs');
const DEFAULT_OUT = join(REPO, 'public/game-models/padok-car.glb');

/** Lead decisions (W3, 02.10.2026). */
export const COPYRIGHT = '© 2026 Падок (padok.bg)';
export const LICENCE = 'All rights reserved — generated by scripts/game/car (GPL-3.0-or-later); Exo 2 font OFL-1.1';

/** gltfpack flags (spec 5.3 step 9). Never -vpf (float positions) and never -ce khr. */
const PACK_FLAGS = ['-cc', '-kn', '-km', '-ke', '-vn', '12', '-vp', '14'];
const ATLAS_SAMPLER = { magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }; // LINEAR, LINEAR_MIPMAP_LINEAR, CLAMP

function parseArgs(argv) {
    const args = { build: null, pov: null, povFrom: null, povRefBuild: null, out: DEFAULT_OUT, work: null, vt: 14, kv: false, measure: false, twinOf: null };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--build') args.build = argv[++i];
        else if (a === '--pov') args.pov = argv[++i];
        else if (a === '--pov-from') args.povFrom = resolve(argv[++i]);
        else if (a === '--pov-ref-build') args.povRefBuild = argv[++i];
        else if (a === '--out') args.out = resolve(argv[++i]);
        else if (a === '--work') args.work = argv[++i];
        else if (a === '--vt') args.vt = Number(argv[++i]);
        else if (a === '--kv') args.kv = true;
        else if (a === '--measure') args.measure = true;
        else if (a === '--twin-of') args.twinOf = argv[++i];
        else throw new Error(`unknown argument ${a}`);
    }
    if (!args.build) {
        throw new Error('usage: node scripts/game/car/pack.mjs --build <build dir> (--pov <pov_metrics.json> | --pov-from <packed glb> --pov-ref-build <ref build>) '
            + '[--out <glb>] [--work <dir>] [--vt 12|14] [--kv] [--measure]');
    }
    args.work ??= join(args.build, 'pack');
    return args;
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * The build must be a clean, full generator build. A determinism twin (--twin-of: the gate's second build, run with
 * --validate-subset none) is accepted when its raw.glb is byte-identical to a clean build's.
 */
function loadBuild(dir, twinOf = null) {
    const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));
    if (twinOf) {
        const main = loadBuild(twinOf);
        if (sha256(readFileSync(join(dir, 'raw.glb'))) !== sha256(main.raw)) {
            throw new Error(`${dir}/raw.glb is not byte-identical to ${twinOf}/raw.glb`);
        }
        report.validate = main.report.validate;
    }
    const problems = [];
    if (report.status?.result !== 'ok') problems.push(`report.status ${report.status?.result}`);
    if (report.selection?.partial) problems.push('a --parts build');
    for (const [name, check] of Object.entries(report.glb?.checks ?? {})) {
        if (!check.ok) problems.push(`GLB check ${name}`);
    }
    if ((report.validate?.summary?.FAIL ?? 1) !== 0) problems.push(`validator FAIL ${report.validate?.summary?.FAIL}`);
    if (report.ao?.status !== 'baked') problems.push('AO not baked');
    if (problems.length) {
        throw new Error(`${dir} is not a clean full build: ${problems.join(', ')}`);
    }
    const raw = readFileSync(join(dir, 'raw.glb'));
    const atlas = readFileSync(join(dir, 'marks_atlas.png'));
    const extras = report.extras_draft;
    if (sha256(atlas) !== extras.marks.pngSha256) {
        throw new Error('marks_atlas.png does not match the build report (extras_draft.marks.pngSha256)');
    }
    const designPath = report.meta?.spec?.design;
    const design = designPath ? JSON.parse(readFileSync(designPath, 'utf8')) : null;
    return { report, raw, atlas, extras, design };
}

const round3 = (v) => Math.round(v * 1000) / 1000;

/**
 * The POV matrix's depth extremes per head yaw (deg), from the run's metrics.json next to pov_metrics.json: the
 * matrix minimum is soft (POV.MATRIX_DEPTH) and feeds postfx rigidDepth, and it is the yawed head that brings the
 * road nearer than the car (W3 panel: 2.065 m at fov 105, yaw -15).
 */
function matrixByYaw(metricsPath, band) {
    if (!existsSync(metricsPath)) {
        return null;
    }
    const configs = JSON.parse(readFileSync(metricsPath, 'utf8')).configs.filter((c) => c.metrics?.depth);
    const out = {};
    for (const yaw of [...new Set(configs.map((c) => c.yawDeg))].sort((a, b) => a - b)) {
        const views = configs.filter((c) => c.yawDeg === yaw);
        const far = views.reduce((a, c) => (c.metrics.depth.farthestCar > a.farthestCar ? { farthestCar: c.metrics.depth.farthestCar, at: c.name } : a), { farthestCar: -Infinity, at: null });
        const road = views.reduce((a, c) => (c.metrics.depth.nearestRoad < a.nearestRoad ? { nearestRoad: c.metrics.depth.nearestRoad, at: c.name } : a), { nearestRoad: Infinity, at: null });
        out[String(yaw)] = {
            farthestCar: far.farthestCar, nearestRoad: road.nearestRoad, configs: views.length, nearestRoadView: road.at,
            rigidDepthHolds: far.farthestCar < band[0] && road.nearestRoad > band[1],
        };
    }
    return out;
}

/**
 * extras.onboard's POV-measured depths (spec 3.3: minRoadDepth >= 3.0 after the D4 fix), the postfx rigidDepth band
 * (spec 6.2) with the head yaws it holds for, and the adopted framing's constants (spec 6.1: carProfile reads them
 * instead of re-typing the report).
 */
function povDepths(path) {
    const pov = JSON.parse(readFileSync(path, 'utf8'));
    const rule = (id) => pov.rules.find((r) => r.id === id);
    const road = rule('POV.NEAREST_ROAD');
    const car = rule('POV.FARTHEST_CAR');
    const matrix = rule('POV.MATRIX_DEPTH');
    if (!road || !car) {
        throw new Error(`${path}: no POV.NEAREST_ROAD / POV.FARTHEST_CAR rule`);
    }
    if (road.status !== 'PASS') {
        throw new Error(`POV.NEAREST_ROAD is ${road.status}: the D4 sight lines are open (spec 3.3 needs >= 3.0 m)`);
    }
    const framing = pov.summary?.framing;
    if (!framing?.key || !framing.constants) {
        throw new Error(`${path}: no framing constants (pack from the R1 POV run: run.mjs --variant <key>)`);
    }
    const minRoadDepth = Math.min(road.value.close, road.value.full);
    const maxCarDepth = Math.max(car.value.close, car.value.full);
    const rigidDepth = [round3(maxCarDepth + 0.1), round3(minRoadDepth - 0.2)];
    return {
        minRoadDepth,
        maxCarDepth,
        rigidDepth,
        matrix: matrix ? {
            farthestCar: matrix.value.farthestCar[0], nearestRoad: matrix.value.nearestRoad[0], configs: matrix.value.configs,
            byYaw: matrixByYaw(join(dirname(path), 'metrics.json'), rigidDepth),
        } : null,
        framing: { key: framing.key, constants: { ...framing.constants } },
        source: 'scripts/game/car/pov (reference view, both framings; matrix = the full sweep, soft)',
        failing: pov.rules.filter((r) => r.status === 'FAIL').map((r) => r.id),
        note: 'rigidDepth = [maxCarDepth + 0.1, minRoadDepth - 0.2] from the reference view (spec 6.2). matrix.byYaw '
            + 'says per head yaw (deg) whether every matrix view keeps road and car outside it; where it does not, the road '
            + 'comes nearer than the farthest car pixel near a screen corner, so the near-field mask there must be '
            + 'coverage-based (halo / halo_pillar / body), not depth-only. framing.constants = the adopted R1 framing '
            + '(pitch, eye lift / forward / side offsets, rim and close angles, full-view floor NDC).',
    };
}

/** The onboard fields povDepths writes, in its order (what --pov-from carries over). */
export const POV_KEYS = Object.freeze(['minRoadDepth', 'maxCarDepth', 'rigidDepth', 'matrix', 'framing', 'source', 'failing', 'note']);

/**
 * Equal as contract data: leaves by === (so -0 equals 0, as it does once JSON.stringify has written the contract),
 * objects by their key sets, arrays and typed arrays (accessor values) element by element in order.
 */
export function sameData(a, b) {
    if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
        if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) return false;
        }
        return true;
    }
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameData(a[key], b[key]));
}

const valueAt = (object, path) => path.split('.').reduce((value, key) => value?.[key], object);
const without = (object, keys) => Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));

/**
 * Where a packed GLB's contract (its extras.padok) is not the pack of the build `ref` (empty: it is): every field of
 * ref's extras_draft, apart from what injectContract adds (onboard's POV fields, licence, copyright), plus halo.fit
 * against `refFit`, the halo tubes' score on ref's own export.
 *
 * @param {object} packed
 * @param {{extras: object}} ref
 * @param {object} refFit
 * @returns {string[]}
 */
export function contractDrift(packed, ref, refFit) {
    const added = { onboard: POV_KEYS, halo: ['fit'] };
    const drift = [];
    for (const key of new Set([...Object.keys(packed), ...Object.keys(ref.extras)])) {
        if (key === 'licence' || key === 'copyright') continue;
        const ok = key in packed && key in ref.extras && (added[key]
            ? sameData(without(packed[key] ?? {}, added[key]), without(ref.extras[key] ?? {}, added[key]))
            : sameData(packed[key], ref.extras[key]));
        if (!ok) drift.push(key);
    }
    if (!sameData(packed.halo?.fit, refFit)) drift.push('halo.fit');
    return drift;
}

/**
 * The nodes the POV harness itself hides in the driver's-eye view (harness.js setOnboardView matches these names; it
 * never reads nodes.onboardHidden). A node counts as hidden only when the contract and the harness both hide it.
 */
export const POV_HIDDEN = Object.freeze(['cockpit_bead', 'headrest', 'controls']);

/**
 * The mesh nodes the POV harness draws in the driver's-eye view, sorted: every LOD0 mesh of a raw export (harness.js
 * classifyP26 drops __lodN and the shadow proxy) minus the contract's nodes.onboardHidden that POV_HIDDEN also hides.
 * Throws when nodes.lod0 does not list exactly those meshes (the engine reads the list, the harness the scene graph).
 *
 * @param {object} json
 * @param {object} extras
 * @returns {string[]}
 */
export function onboardVisibleNodes(json, extras) {
    const lod0 = json.nodes.filter((node) => node.mesh !== undefined && !/__lod\d|shadow_proxy/i.test(node.name ?? '')).map((node) => node.name);
    if (!sameData([...lod0].sort(), [...extras.nodes.lod0].sort())) {
        throw new Error(`extras nodes.lod0 (${extras.nodes.lod0.join(', ')}) does not list the export's LOD0 meshes (${lod0.join(', ')})`);
    }
    const hidden = extras.nodes.onboardHidden.filter((name) => POV_HIDDEN.includes(name));
    return lod0.filter((name) => !hidden.includes(name)).sort();
}

const nodeTransform = (node) => (node.matrix
    ? { matrix: node.matrix }
    : { translation: node.translation ?? [0, 0, 0], rotation: node.rotation ?? [0, 0, 0, 1], scale: node.scale ?? [1, 1, 1] });

/**
 * What the POV harness draws of a raw export's mesh node: its transform chain up to the scene root (each node by name
 * with its local transform; the wheel empties carry the tyres' hubs) and, per primitive, the mode, the POSITION values
 * and the index values.
 */
function onboardGeometry(json, bin, name) {
    const index = json.nodes.findIndex((node) => node.name === name);
    const parentOf = new Map();
    json.nodes.forEach((node, i) => (node.children ?? []).forEach((child) => parentOf.set(child, i)));
    const chain = [];
    for (let i = index; i !== undefined; i = parentOf.get(i)) {
        chain.push({ name: json.nodes[i].name ?? null, ...nodeTransform(json.nodes[i]) });
    }
    const primitives = json.meshes[json.nodes[index].mesh].primitives.map((primitive) => ({
        mode: primitive.mode ?? 4,
        position: readAccessor(json, bin, primitive.attributes.POSITION).values,
        indices: primitive.indices === undefined ? null : readAccessor(json, bin, primitive.indices).values,
    }));
    return { chain, primitives };
}

/** report.frame as the POV harness reads it (server.mjs padokProfile, makeFrame). */
const POV_FRAME = ['s_per_mm', 'x_mid_mm', 'theta_rad', 'ground_Z_front', 'game_scale', 'game_length_m'];
/** The design points the POV harness measures from (server.mjs padokProfile: the eye check, the opening, the FW knee). */
const POV_DESIGN = ['cockpit.helmet.eye', 'cockpit.opening_inner_edge', 'front_wing.endplate'];
/**
 * The contract fields that place the eye, the camera-space tub and the wheels, and the node lists the engine's onboard
 * view reads (a list change refuses even where the harness would draw the same view: the game's view moved).
 */
const POV_EXTRAS = ['eye', 'helmet', 'cockpit.opening', 'cockpit.floorY', 'wheels', 'nodes.wheels', 'nodes.hubLocal', 'nodes.lod0', 'nodes.onboardHidden'];

/**
 * Every input the POV harness reads from a build where it differs from the reference build's (empty: the POV harness
 * would draw the reference's view; module header (b)).
 *
 * @param {{report: object, raw: Buffer, extras: object, design: object|null}} build
 * @param {{report: object, raw: Buffer, extras: object, design: object|null}} ref
 * @returns {string[]}
 */
export function povInputDrift(build, ref) {
    const drift = [];
    const frame = (b) => Object.fromEntries(POV_FRAME.map((key) => [key, b.report.frame?.[key]]));
    if (!sameData(frame(build), frame(ref))) drift.push('report.frame');
    if (!build.design || !ref.design) {
        drift.push('the design JSON (report.meta.spec.design is not readable)');
    } else {
        drift.push(...POV_DESIGN.filter((path) => !sameData(valueAt(build.design, path), valueAt(ref.design, path))).map((path) => `design ${path}`));
    }
    drift.push(...POV_EXTRAS.filter((path) => !sameData(valueAt(build.extras, path), valueAt(ref.extras, path))).map((path) => `extras.${path}`));
    const mine = parseGlb(build.raw);
    const theirs = parseGlb(ref.raw);
    const visible = onboardVisibleNodes(mine.json, build.extras);
    const refVisible = onboardVisibleNodes(theirs.json, ref.extras);
    if (!sameData(visible, refVisible)) {
        drift.push(`the onboard-visible nodes (${visible.join(', ')}; the reference: ${refVisible.join(', ')})`);
    }
    const changed = visible.filter((name) => refVisible.includes(name)
        && !sameData(onboardGeometry(mine.json, mine.bin, name), onboardGeometry(theirs.json, theirs.bin, name)));
    if (changed.length) {
        drift.push(`the geometry or transform chain of ${changed.join(', ')}`);
    }
    return drift;
}

/**
 * --pov-from: the POV fields of an earlier packed GLB, after proving that GLB is the pack of the reference build and
 * that this build's onboard view is the reference build's (module header). Returns them in povDepths' key order.
 */
export function povFromGlb(refGlbPath, build, refBuildDir) {
    const ref = loadBuild(refBuildDir);
    const packed = parseGlb(readFileSync(refGlbPath)).json.nodes.find((n) => n.name === 'padok_car')?.extras?.padok;
    const onboard = packed?.onboard;
    if (!onboard || POV_KEYS.some((key) => !(key in onboard) && key !== 'note')) {
        throw new Error(`${refGlbPath}: no POV onboard fields (${POV_KEYS.join(', ')}) to carry over`);
    }
    const refExport = parseGlb(ref.raw);
    const refFit = scoreHaloTubes(ref.extras.halo.tubes, haloClasses(refExport.json, refExport.bin), ref.extras.eye.design);
    const notTheRef = contractDrift(packed, ref, refFit);
    if (notTheRef.length) {
        throw new Error(`--pov-from: ${refGlbPath} is not the pack of ${refBuildDir} (extras.padok ${notTheRef.join(', ')} differ): `
            + '--pov-ref-build must be the build that GLB was packed from');
    }
    const drift = povInputDrift(build, ref);
    if (drift.length) {
        throw new Error(`--pov-from: ${drift.join('; ')} differ from ${refBuildDir}: run the POV harness`);
    }
    return Object.fromEntries(POV_KEYS.filter((key) => key in onboard).map((key) => [key, structuredClone(onboard[key])]));
}

/** Steps 1-2: extras, copyright and the atlas binding on the raw export. `pov` = a pov_metrics.json path, or the
 * fields povFromGlb carried over. */
export function injectContract(build, pov) {
    const { json, bin } = parseGlb(build.raw);
    if (json.extensionsUsed?.length || json.images?.length) {
        throw new Error('raw.glb already carries extensions / images: pass the generator export');
    }
    const extras = structuredClone(build.extras);
    extras.halo.fit = scoreHaloTubes(extras.halo.tubes, haloClasses(json, bin), extras.eye.design);
    extras.onboard = { ...extras.onboard, ...(typeof pov === 'string' ? povDepths(pov) : pov) };
    extras.licence = LICENCE;
    extras.copyright = COPYRIGHT;
    json.asset = { ...json.asset, copyright: COPYRIGHT };
    const root = json.nodes[nodeIndex(json, 'padok_car')];
    root.extras = { padok: extras };

    const material = json.materials.findIndex((m) => m.name === 'padok_paint');
    if (material < 0) {
        throw new Error('no padok_paint material');
    }
    const appended = appendBufferView(json, bin, build.atlas);
    json.images = [{ name: 'padok_marks_atlas', mimeType: 'image/png', bufferView: appended.view }];
    json.samplers = [{ ...ATLAS_SAMPLER }];
    json.textures = [{ name: 'padok_marks_atlas', source: 0, sampler: 0 }];
    json.materials[material].pbrMetallicRoughness = { ...json.materials[material].pbrMetallicRoughness, baseColorTexture: { index: 0, texCoord: 0 } };

    return buildGlb(json, appended.bin);
}

function gltfpack(input, output, vt, kv) {
    const flags = [...PACK_FLAGS, '-vt', String(vt), ...(kv ? ['-kv'] : [])];
    execFileSync(process.execPath, [GLTFPACK, '-i', input, '-o', output, ...flags], { stdio: ['ignore', 'pipe', 'inherit'] });
    // gltfpack writes its own `asset` (version + generator) and drops the copyright: put it back (JSON only; the BIN
    // chunk and every bufferView stay byte for byte)
    const { json, bin } = parseGlb(readFileSync(output));
    json.asset = { ...json.asset, copyright: COPYRIGHT };
    writeFileSync(output, buildGlb(json, bin));
    return flags;
}

/** Step 3 + 3b: gltfpack, then mirror_glass's float UVs; writes `packedPath`. */
async function packGeometry(injected, injectedPath, packedPath, vt, kv) {
    const flags = gltfpack(injectedPath, packedPath, vt, kv);
    const restored = await restoreMirrorGlassUvs(injected, readFileSync(packedPath));
    writeFileSync(packedPath, restored.glb);
    return { packed: restored.glb, flags, mirrorGlass: restored.report };
}

function carWebp(input, output) {
    const log = execFileSync(process.execPath, [CAR_WEBP, input, '--out', output], { encoding: 'utf8' });
    return log.trim().split('\n');
}

/**
 * An accessor of a gltfpack output as numbers (normalized integers mapped to [0, 1] / [-1, 1]): meshopt-compressed
 * views through three.js' MeshoptDecoder, plain views directly.
 */
async function decodeAccessor(json, bin, index) {
    const accessor = json.accessors[index];
    const view = json.bufferViews[accessor.bufferView];
    const ext = view.extensions?.EXT_meshopt_compression;
    if (!ext) {
        return readAccessor(json, bin, index).values;
    }
    const { MeshoptDecoder } = await import('three/addons/libs/meshopt_decoder.module.js');
    await MeshoptDecoder.ready;
    const component = { 5121: 1, 5123: 2, 5125: 4, 5126: 4, 5120: 1, 5122: 2 }[accessor.componentType];
    const items = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[accessor.type];
    const stride = ext.byteStride;
    const target = new Uint8Array(ext.count * stride);
    const source = new Uint8Array(bin.buffer, bin.byteOffset + (ext.byteOffset ?? 0), ext.byteLength);
    MeshoptDecoder.decodeGltfBuffer(target, ext.count, stride, source, ext.mode, ext.filter ?? 'NONE');
    const dv = new DataView(target.buffer);
    const out = new Float64Array(accessor.count * items);
    const read = { 5121: (o) => dv.getUint8(o), 5123: (o) => dv.getUint16(o, true), 5122: (o) => dv.getInt16(o, true), 5120: (o) => dv.getInt8(o), 5126: (o) => dv.getFloat32(o, true) }[accessor.componentType];
    const max = { 5121: 255, 5123: 65535, 5122: 32767, 5120: 127, 5126: 1 }[accessor.componentType];
    for (let i = 0; i < accessor.count; i++) {
        for (let k = 0; k < items; k++) {
            const v = read((accessor.byteOffset ?? 0) + i * stride + k * component);
            out[i * items + k] = accessor.normalized ? (accessor.componentType === 5120 || accessor.componentType === 5122 ? Math.max(v / max, -1) : v / max) : v;
        }
    }
    return out;
}

/** A named node's mesh in a gltfpack output: on the node, or on its child (quantized meshes move under it with their dequantization transform). */
function packedMesh(json, name) {
    const named = json.nodes[nodeIndex(json, name)];
    const node = named.mesh !== undefined ? named : json.nodes[named.children[0]];
    return { node, primitive: json.meshes[node.mesh].primitives[0], translation: node.translation ?? [0, 0, 0], scale: node.scale ?? [1, 1, 1] };
}

/**
 * Step 3b: mirror_glass's TEXCOORD_0 back as plain floats (spec 3.2: UVs 0-1 per glass). gltfpack quantizes UVs and
 * keeps the dequantization only in a KHR_texture_transform on a texture; padok_mirror_glass has none (wave 5 binds the
 * mirror render target at run time), so a quantized copy would decode to 0-0.25. Each packed vertex takes the UV of
 * the raw export vertex at its position (14-bit positions move a vertex < 0.2 mm; the glass's distinct vertices are
 * millimetres apart, and coincident ones carry the same UV), written as a FLOAT VEC2 accessor in a plain bufferView.
 */
async function restoreMirrorGlassUvs(rawGlb, packedGlb) {
    const raw = parseGlb(rawGlb);
    const rawPrimitive = raw.json.meshes[raw.json.nodes[nodeIndex(raw.json, 'mirror_glass')].mesh].primitives[0];
    const rp = readAccessor(raw.json, raw.bin, rawPrimitive.attributes.POSITION).values;
    const ru = readAccessor(raw.json, raw.bin, rawPrimitive.attributes.TEXCOORD_0).values;
    const { json, bin } = parseGlb(packedGlb);
    const { primitive, translation: t, scale: s } = packedMesh(json, 'mirror_glass');
    const pp = await decodeAccessor(json, bin, primitive.attributes.POSITION);
    const cell = 0.0005;
    const key = (x, y, z) => `${x},${y},${z}`;
    const grid = new Map();
    for (let i = 0; i < rp.length / 3; i++) {
        const k = key(Math.round(rp[i * 3] / cell), Math.round(rp[i * 3 + 1] / cell), Math.round(rp[i * 3 + 2] / cell));
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
    }
    const count = pp.length / 3;
    const uv = new Float32Array(count * 2);
    const perGlass = { left: { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }, right: { min: [Infinity, Infinity], max: [-Infinity, -Infinity] } };
    let worst = 0;
    for (let i = 0; i < count; i++) {
        const p = [0, 1, 2].map((k) => pp[i * 3 + k] * s[k] + t[k]);
        const g = p.map((v) => Math.round(v / cell));
        let best = Infinity;
        let match = [];
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
            for (const j of grid.get(key(g[0] + dx, g[1] + dy, g[2] + dz)) ?? []) {
                const d = Math.hypot(p[0] - rp[j * 3], p[1] - rp[j * 3 + 1], p[2] - rp[j * 3 + 2]);
                if (d < best - 1e-7) {
                    best = d;
                    match = [j];
                } else if (d <= best + 1e-7) {
                    match.push(j);
                }
            }
        }
        if (!(best <= cell)) {
            throw new Error(`mirror_glass vertex ${i}: no raw vertex within 0.5 mm (nearest ${(best * 1000).toFixed(2)} mm)`);
        }
        const [j] = match;
        if (match.some((m) => ru[m * 2] !== ru[j * 2] || ru[m * 2 + 1] !== ru[j * 2 + 1])) {
            throw new Error(`mirror_glass vertex ${i}: coincident raw vertices with different UVs`);
        }
        worst = Math.max(worst, best);
        uv[i * 2] = ru[j * 2];
        uv[i * 2 + 1] = ru[j * 2 + 1];
        const glass = perGlass[p[0] >= 0 ? 'left' : 'right'];
        for (let k = 0; k < 2; k++) {
            glass.min[k] = Math.min(glass.min[k], uv[i * 2 + k]);
            glass.max[k] = Math.max(glass.max[k], uv[i * 2 + k]);
        }
    }
    for (const [side, glass] of Object.entries(perGlass)) {
        if (glass.min.some((v) => v !== 0) || glass.max.some((v) => v !== 1)) {
            throw new Error(`mirror_glass ${side} glass UVs span ${glass.min} - ${glass.max}, not 0-1 (spec 3.2)`);
        }
    }
    // the match is unambiguous only while the quantization error stays well under the glass's vertex spacing
    let spacing = Infinity;
    for (let i = 0; i < rp.length / 3; i++) {
        for (let j = i + 1; j < rp.length / 3; j++) {
            const d = Math.hypot(rp[i * 3] - rp[j * 3], rp[i * 3 + 1] - rp[j * 3 + 1], rp[i * 3 + 2] - rp[j * 3 + 2]);
            if (d > 1e-7) spacing = Math.min(spacing, d);
        }
    }
    if (worst > 0.25 * spacing) {
        throw new Error(`mirror_glass: position match ${(worst * 1000).toFixed(3)} mm is not well under the vertex spacing ${(spacing * 1000).toFixed(3)} mm`);
    }
    const appended = appendBufferView(json, bin, Buffer.from(uv.buffer, uv.byteOffset, uv.byteLength));
    json.bufferViews[appended.view].target = 34962; // ARRAY_BUFFER
    const accessor = { bufferView: appended.view, componentType: 5126, count, type: 'VEC2', min: [0, 0], max: [1, 1] };
    if (primitive.attributes.TEXCOORD_0 !== undefined) {
        // a -kv pack kept a quantized copy: replace that accessor in place (its bytes stay in the shared stream)
        json.accessors[primitive.attributes.TEXCOORD_0] = accessor;
    } else {
        json.accessors.push(accessor);
        primitive.attributes.TEXCOORD_0 = json.accessors.length - 1;
    }
    return { glb: buildGlb(json, appended.bin), report: { vertices: count, bytes: uv.byteLength, worstMatchMm: round3(worst * 1000), minSpacingMm: round3(spacing * 1000), perGlass } };
}

/** The UV error (atlas px) of the packed body's mark / number vertices against the raw export (nearest raw vertex of the same flags). */
async function uvError(rawGlb, packedGlb, atlasSize) {
    const raw = parseGlb(rawGlb);
    const packed = parseGlb(packedGlb);
    const rawMesh = raw.json.meshes[raw.json.nodes[nodeIndex(raw.json, 'body')].mesh].primitives[0];
    const rp = readAccessor(raw.json, raw.bin, rawMesh.attributes.POSITION).values;
    const ru = readAccessor(raw.json, raw.bin, rawMesh.attributes.TEXCOORD_0).values;
    const rc = readAccessor(raw.json, raw.bin, rawMesh.attributes.COLOR_0).values;
    const { primitive: prim, translation: t, scale: s } = packedMesh(packed.json, 'body');
    const pp = await decodeAccessor(packed.json, packed.bin, prim.attributes.POSITION);
    const pu = await decodeAccessor(packed.json, packed.bin, prim.attributes.TEXCOORD_0);
    const pc = await decodeAccessor(packed.json, packed.bin, prim.attributes.COLOR_0);
    const tr = packed.json.materials[prim.material].pbrMetallicRoughness?.baseColorTexture?.extensions?.KHR_texture_transform;
    const uOff = tr?.offset ?? [0, 0];
    const uScale = tr?.scale ?? [1, 1];
    // raw vertex lookup on a 0.5 mm grid (game metres)
    const cell = 0.0005;
    const key = (x, y, z) => `${Math.round(x / cell)},${Math.round(y / cell)},${Math.round(z / cell)}`;
    const grid = new Map();
    for (let i = 0; i < rp.length / 3; i++) {
        if (![1, 3].includes(Math.round(rc[i * 4 + 1] * 4))) continue; // mark and number faces (flags 1, 3)
        const k = key(rp[i * 3], rp[i * 3 + 1], rp[i * 3 + 2]);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
    }
    let worst = 0;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < pp.length / 3; i++) {
        if (![1, 3].includes(Math.round(pc[i * 4 + 1] * 4))) continue;
        const x = pp[i * 3] * s[0] + t[0];
        const y = pp[i * 3 + 1] * s[1] + t[1];
        const z = pp[i * 3 + 2] * s[2] + t[2];
        const u = pu[i * 2] * uScale[0] + uOff[0];
        const v = pu[i * 2 + 1] * uScale[1] + uOff[1];
        let best = Infinity;
        const [gx, gy, gz] = [Math.round(x / cell), Math.round(y / cell), Math.round(z / cell)];
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
            for (const j of grid.get(`${gx + dx},${gy + dy},${gz + dz}`) ?? []) {
                best = Math.min(best, Math.hypot((u - ru[j * 2]) * atlasSize[0], (v - ru[j * 2 + 1]) * atlasSize[1]));
            }
        }
        if (Number.isFinite(best)) {
            worst = Math.max(worst, best);
            sum += best;
            n++;
        }
    }
    return { markVertices: n, maxPx: Math.round(worst * 1000) / 1000, meanPx: n ? Math.round((sum / n) * 1000) / 1000 : null };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.povFrom ? !args.povRefBuild || !existsSync(args.povFrom) : !args.pov || !existsSync(args.pov)) {
        throw new Error('--pov <pov_metrics.json> (the R1 POV run of this build) or --pov-from <packed glb> --pov-ref-build <dir> is required');
    }
    mkdirSync(args.work, { recursive: true });
    const build = loadBuild(args.build, args.twinOf);
    const budget = build.design ? build.design.budgets.glb_bytes_max : 1300000;
    const pov = args.povFrom ? povFromGlb(args.povFrom, build, args.povRefBuild) : args.pov;
    const injected = injectContract(build, pov);
    const injectedPath = join(args.work, 'raw_contract.glb');
    writeFileSync(injectedPath, injected);
    const report = { build: { raw: sha256(build.raw), atlas: sha256(build.atlas), designSha256: build.extras.generator.designSha256 }, injected: { bytes: injected.length, sha256: sha256(injected) } };
    report.pov = args.povFrom ? { carriedFrom: args.povFrom, sha256: sha256(readFileSync(args.povFrom)), refBuild: args.povRefBuild } : { metrics: args.pov };

    if (args.measure) {
        report.variants = [];
        for (const vt of [12, 14]) {
            for (const kv of [false, true]) {
                const packedPath = join(args.work, `packed_vt${vt}${kv ? '_kv' : ''}.glb`);
                const { packed } = await packGeometry(injected, injectedPath, packedPath, vt, kv);
                const webpPath = join(args.work, `final_vt${vt}${kv ? '_kv' : ''}.glb`);
                carWebp(packedPath, webpPath);
                report.variants.push({ vt, kv, packedBytes: packed.length, finalBytes: readFileSync(webpPath).length, uv: await uvError(injected, packed, build.extras.marks.atlas) });
            }
        }
    }
    const packedPath = join(args.work, 'packed.glb');
    const { packed, flags, mirrorGlass } = await packGeometry(injected, injectedPath, packedPath, args.vt, args.kv);
    report.gltfpack = { version: JSON.parse(readFileSync(join(REPO, 'node_modules/gltfpack/package.json'), 'utf8')).version, flags };
    report.packed = { bytes: packed.length, sha256: sha256(packed), uv: await uvError(injected, packed, build.extras.marks.atlas), mirrorGlass };
    const finalTmp = join(args.work, 'padok-car.glb');
    report.webp = carWebp(packedPath, finalTmp);
    const final = readFileSync(finalTmp);
    const { json } = parseGlb(final);
    const used = json.extensionsUsed ?? [];
    if (used.includes('KHR_meshopt_compression') || !used.includes('EXT_meshopt_compression')) {
        throw new Error(`meshopt extension ${used.join(', ')}: three r180 reads only EXT_meshopt_compression`);
    }
    if (final.length > budget) {
        throw new Error(`padok-car.glb is ${final.length} B, over the ${budget} B budget`);
    }
    report.final = { bytes: final.length, budget, sha256: sha256(final), version: sha256(final).slice(0, 8), extensionsUsed: used, extensionsRequired: json.extensionsRequired ?? [] };
    writeFileSync(join(args.work, 'pack-report.json'), `${JSON.stringify(report, null, 1)}\n`);
    mkdirSync(dirname(args.out), { recursive: true });
    const tmp = `${args.out}.tmp`;
    writeFileSync(tmp, final);
    renameSync(tmp, args.out);
    console.log(`padok-car.glb ${final.length} B (budget ${budget}), sha256 ${report.final.sha256}`);
    console.log(`packed geometry ${packed.length} B, UV error on the mark faces max ${report.packed.uv.maxPx} px (mean ${report.packed.uv.meanPx}) at -vt ${args.vt}`);
    console.log(`mirror_glass: ${mirrorGlass.vertices} float UVs (${mirrorGlass.bytes} B), 0-1 per glass, worst position match ${mirrorGlass.worstMatchMm} mm`);
    const fit = parseGlb(injected).json.nodes.find((n) => n.name === 'padok_car').extras.padok.halo.fit;
    console.log(`halo tubes: shadow IoU full ${fit.full.iou}, low ${fit.low.iou} (the legacy HALO_TUBES at this eye: ${fit.legacyTubesAtThisEye.full})`);
    console.log(`-> ${args.out}; now: node scripts/game/sync-car-contract.mjs (writes ?v=${report.final.version})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main();
}
