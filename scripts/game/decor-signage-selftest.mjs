/**
 * Trackside signage and barriers (decor.js, hoardings.js; step 7 W1.5/W1.6),
 * checked on the real decor build of every circuit, phone and desktop:
 *
 *   - every hoarding and footbridge board reads left to right for the viewer
 *     it faces (the UV gradient · the viewer's right > 0) and upright; every
 *     track board's front faces its own row's centreline (no board turns its
 *     back to the track at a chicane) and its back faces the other way;
 *   - no board inside the drivable corridor (track.js wallLeft/wallRight): on
 *     a permanent circuit every board stands 0.3 m behind the sim's wall, on
 *     the top of the barrier there as trackside.js and decor draw it (armco,
 *     pit-straight concrete, Tecpro, tyre belt), also over a terrain sunk far
 *     below the verge;
 *   - the garage numbers read the right way round on both pit sides: the
 *     facade's u direction times the drawn glyph's x scale is positive, and
 *     each plate sits over the viewer's left door edge;
 *   - the brand boards: Падок with the logo's red dot, padok.bg, ПРОГНОЗИ,
 *     the tricolour; the gantry shows the logo and the circuit's Cyrillic
 *     name (no Latin, so no official name or sponsor); no "F1" anywhere in
 *     the world's text;
 *   - concrete walls: the darker tone, the faint normal, a joint every 3 m on
 *     the track side, written into the wall's own arrays with the normals
 *     three would compute; the pit wall shares the exported wall materials;
 *   - props behind a street circuit's walls stand on its short verge, except
 *     on the pit side of the pit rows, where the verge stays full width;
 *   - pit-wall monitors face the pit lane and glow only at night;
 *   - sausage kerbs (sausageKerbs.js, in trackside.js's chunk): rounded humps
 *     on the chords of the kerb line, 0.3 m apart, yellow with dark chevrons
 *     at Monza, both meshes on the old kerb's material settings; attached with
 *     the barriers where the circuit has them, none left in decor;
 *   - on the whole track group with its real ground (step 7 W6): the gravel
 *     lies 4 cm over the verge at every row and no grass or land comes through
 *     a run-off strip; nothing of decor hangs over a road but the structures
 *     built across it; no pit building stands over another part of the lap or
 *     in the air; Monaco's masonry is a shaded tone near its verge's;
 *   - the night masts: every light has its lamp, none of them stands in a
 *     house, a stand or the pits, or closer than 8 m in front of a TV lens;
 *     Bahrain and Losail have one every 60 m, the new ones without a light.
 *
 *   node scripts/game/decor-signage-selftest.mjs [slug ...]
 *
 * With slugs, the checks that need a particular circuit (a street circuit,
 * both pit sides, enough footbridges) only check what the run has.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

import * as THREE from 'three';

import { sunDirectionFor } from '../../resources/js/game/atmosphere.js';
import { CIRCUITS, circuitFor } from '../../resources/js/game/circuits.js';
import { buildCircuitDecor, concreteWallGeometry, groundY, wallGeometry, wallMaterialsOf } from '../../resources/js/game/decor.js';
import { BRAND_WORDS, circuitNameBg } from '../../resources/js/game/hoardings.js';
import { buildTrackMeshes, vergeHeight } from '../../resources/js/game/mesh.js';
import { addSausageKerbs } from '../../resources/js/game/sausageKerbs.js';
import { insideRing } from '../../resources/js/game/scenery.js';
import { addSightTags } from '../../resources/js/game/sightTags.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { attachDressing } from '../../resources/js/game/trackDressing.js';
import { ARMCO, BARRIER, CONCRETE_WALL, attachTrackside, barrierKinds } from '../../resources/js/game/trackside.js';
import { PLACE, createTvDirector } from '../../resources/js/game/tvDirector.js';

let checks = 0;

/**
 * @param {string} name
 * @param {() => void} fn
 */
function check(name, fn) {
    fn();
    checks++;
    console.log(`OK ${name}`);
}

// ── A recording 2D canvas (the decor draws its textures through it) ──────

const canvases = [];

function makeContext() {
    const state = { fillStyle: '#000000', strokeStyle: '#000000', font: '10px sans-serif', ox: 0, sx: 1, stack: [] };
    const calls = [];
    const handlers = {
        calls,
        save: () => state.stack.push({ ox: state.ox, sx: state.sx }),
        restore: () => Object.assign(state, state.stack.pop()),
        translate: (x) => {
            state.ox += state.sx * x;
        },
        scale: (x) => {
            state.sx *= x;
        },
        measureText: (text) => {
            const size = Number(/(\d+)px/.exec(state.font)?.[1] ?? 10);
            return { width: String(text).length * size * 0.6 };
        },
        fillText: (text, x, y) => calls.push({ op: 'text', text: String(text), x: state.ox + state.sx * x, y, sx: Math.sign(state.sx), style: state.fillStyle }),
        fillRect: (x, y, w, h) => calls.push({ op: 'rect', x, y, w, h, style: state.fillStyle }),
        arc: (x, y, r) => calls.push({ op: 'arc', x, y, r, style: state.fillStyle }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        createPattern: () => ({}),
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
    };
    return new Proxy({}, {
        get: (target, prop) => (prop in handlers ? handlers[prop] : prop in state ? state[prop] : () => {}),
        set: (target, prop, value) => {
            state[prop] = value;
            return true;
        },
    });
}

globalThis.document = {
    createElement: () => {
        const canvas = { width: 0, height: 0, style: {} };
        const context = makeContext();
        canvas.getContext = () => context;
        canvas.calls = context.calls;
        canvases.push(canvas);
        return canvas;
    },
};

// ── Geometry helpers ─────────────────────────────────────────────────────

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Per triangle: its world corners, uv, front normal (from the winding) and
 * the in-plane gradients of u and v.
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {number} start   first index
 * @param {number} count   indices
 * @param {THREE.Matrix4} [matrix]
 * @returns {Array<{centre: THREE.Vector3, normal: THREE.Vector3, du: THREE.Vector3, dv: THREE.Vector3, uv: number[], shading: THREE.Vector3|null}>}
 */
function triangles(geometry, start = 0, count = geometry.index.count, matrix = null) {
    const { position, uv, normal } = geometry.attributes;
    const index = geometry.index;
    const out = [];
    const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (let t = start; t < start + count; t += 3) {
        const ids = [index.getX(t), index.getX(t + 1), index.getX(t + 2)];
        ids.forEach((id, k) => {
            p[k].fromBufferAttribute(position, id);
            if (matrix) {
                p[k].applyMatrix4(matrix);
            }
        });
        const e1 = p[1].clone().sub(p[0]);
        const e2 = p[2].clone().sub(p[0]);
        const n = e1.clone().cross(e2);
        if (n.lengthSq() < 1e-12) {
            continue;
        }
        n.normalize();
        // Gradient g in the plane: g·e1 = d1, g·e2 = d2.
        const a = e1.dot(e1);
        const b = e1.dot(e2);
        const c = e2.dot(e2);
        const det = a * c - b * b;
        const gradient = (k) => {
            const d1 = uv.getComponent(ids[1], k) - uv.getComponent(ids[0], k);
            const d2 = uv.getComponent(ids[2], k) - uv.getComponent(ids[0], k);
            const s = (d1 * c - d2 * b) / det;
            const r = (d2 * a - d1 * b) / det;
            return e1.clone().multiplyScalar(s).add(e2.clone().multiplyScalar(r));
        };
        const shading = normal ? new THREE.Vector3().fromBufferAttribute(normal, ids[0]) : null;
        if (shading && matrix) {
            shading.transformDirection(matrix);
        }
        out.push({
            centre: p[0].clone().add(p[1]).add(p[2]).divideScalar(3),
            normal: n,
            du: gradient(0),
            dv: gradient(1),
            uv: [uv.getX(ids[0]), uv.getY(ids[0])],
            shading,
        });
    }
    return out;
}

/** The viewer's right hand when facing a front face with this normal. */
function viewerRight(normal) {
    return normal.clone().negate().cross(UP).normalize();
}

/** Atlas cell 15 (column 7, lower row): the plain grey back of a board. */
const isBack = (tri) => tri.uv[0] > 7 / 8 && tri.uv[1] < 0.5;

/** Every geometry of a BatchedMesh as triangles (indices are batch-global). */
function batchTriangles(mesh) {
    const out = [];
    for (let id = 0; id < mesh._geometryCount; id++) {
        const range = mesh.getGeometryRangeAt(id);
        out.push(...triangles(mesh.geometry, range.indexStart, range.indexCount));
    }
    return out;
}

function find(root, test) {
    const found = [];
    root.traverse((object) => {
        if (test(object)) {
            found.push(object);
        }
    });
    return found;
}

function nearestRow(track, x, z) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < track.count; i++) {
        const d = (track.xs[i] - x) ** 2 + (track.zs[i] - z) ** 2;
        if (d < bestD) {
            bestD = d;
            best = i;
        }
    }
    return best;
}

// ── The builds ───────────────────────────────────────────────────────────

const slugs = process.argv.slice(2).length > 0 ? process.argv.slice(2) : Object.keys(CIRCUITS);
/** Every circuit: the coverage minimums apply (a subset checks what it has). */
const fullRun = Object.keys(CIRCUITS).every((slug) => slugs.includes(slug));
const sampler = { heightAt: () => -0.6 };
const builds = [];
for (const slug of slugs) {
    const data = JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));
    const circuit = circuitFor(data.slug);
    const track = prepareTrack(data, circuit);
    for (const lowPower of [true, false]) {
        const first = canvases.length;
        const decor = buildCircuitDecor(track, circuit, sampler, { lowPower, visualsV2: true });
        decor.group.updateMatrixWorld(true);
        builds.push({ slug, circuit, track, lowPower, decor, canvases: canvases.slice(first) });
    }
}
const tag = (build) => `${build.slug}/${build.lowPower ? 'phone' : 'desktop'}`;

check(`hoarding and footbridge boards read left to right and upright for their viewer (${slugs.length} circuits × 2 tiers)`, () => {
    let boards = 0;
    for (const build of builds) {
        const [mesh] = find(build.decor.group, (o) => o.isBatchedMesh && o.name === 'hoardings');
        assert.ok(mesh, `${tag(build)}: hoardings`);
        for (const tri of batchTriangles(mesh)) {
            if (isBack(tri)) {
                continue;
            }
            assert.ok(tri.du.dot(viewerRight(tri.normal)) > 0, `${tag(build)}: a board at ${tri.centre.toArray().map((v) => v.toFixed(1))} reads mirrored`);
            assert.ok(tri.dv.dot(UP) > 0, `${tag(build)}: a board upside down`);
            assert.ok(tri.shading.dot(tri.normal) > 0.99, `${tag(build)}: shading normal against the face at ${tri.centre.toArray().map((v) => v.toFixed(1))}`);
            boards++;
        }
    }
    assert.ok(boards > 1000 || !fullRun, `${boards} board triangles`);
});

/**
 * Every track board of a hoardings batch (fronts and backs, 8 vertices each):
 * its lap metres, side, lateral, the bottom corners and both windings.
 *
 * @param {THREE.BatchedMesh} mesh
 * @returns {Array<{meters: number[], side: number, lateral: number[], bottom: THREE.Vector3[], front: THREE.Vector3, back: THREE.Vector3}>}
 */
function trackBoards(mesh) {
    const { position, aLateral, aAlong } = mesh.geometry.attributes;
    const index = mesh.geometry.index;
    const out = [];
    const corner = (v) => new THREE.Vector3().fromBufferAttribute(position, v);
    const winding = (a, b, c) => corner(b).sub(corner(a)).cross(corner(c).sub(corner(a))).normalize();
    for (let id = 0; id < mesh._geometryCount; id++) {
        const range = mesh.getGeometryRangeAt(id);
        // boardsGeometry: per board 6 front indices (two triangles), then 6 back.
        for (let t = range.indexStart; t < range.indexStart + range.indexCount; t += 12) {
            const ids = Array.from({ length: 12 }, (_, k) => index.getX(t + k));
            const base = Math.min(...ids);
            if (aLateral.getX(base) === 0) {
                continue; // the footbridge band
            }
            out.push({
                meters: [0, 1].map((k) => aAlong.getX(base + k)),
                side: Math.sign(aLateral.getX(base)),
                lateral: [0, 1].map((k) => Math.abs(aLateral.getX(base + k))),
                bottom: [corner(base), corner(base + 1)],
                front: winding(ids[0], ids[1], ids[2]),
                back: winding(ids[6], ids[7], ids[8]),
            });
        }
    }
    return out;
}

/** Row, next row and the fraction between them at lap metres m. */
function rowsAt(track, m) {
    const steps = m / track.spacing;
    const i = ((Math.floor(steps) % track.count) + track.count) % track.count;
    return [i, (i + 1) % track.count, steps - Math.floor(steps)];
}

function lerpRows(track, m, fn) {
    const [i, j, f] = rowsAt(track, m);
    return fn(i) + (fn(j) - fn(i)) * f;
}

check('every track board faces its own row\'s centreline (none turns its back at a chicane); its back faces away', () => {
    let boards = 0;
    for (const build of builds) {
        const [mesh] = find(build.decor.group, (o) => o.isBatchedMesh && o.name === 'hoardings');
        const { track } = build;
        for (const board of trackBoards(mesh)) {
            const [i] = rowsAt(track, (board.meters[0] + board.meters[1]) / 2);
            const centre = board.bottom[0].clone().add(board.bottom[1]).multiplyScalar(0.5);
            const toTrack = new THREE.Vector3(track.xs[i] - centre.x, 0, track.zs[i] - centre.z).normalize();
            assert.ok(board.front.dot(toTrack) > 0.5, `${tag(build)}: the board at ${board.meters[0].toFixed(0)} m turns its back to the track (${board.front.dot(toTrack).toFixed(2)}, lateral ${board.lateral.map((v) => v.toFixed(1))})`);
            assert.ok(board.back.dot(board.front) < -0.999, `${tag(build)}: the back at ${board.meters[0].toFixed(0)} m winds like the front`);
            boards++;
        }
    }
    assert.ok(boards > 1000 || !fullRun, `${boards} boards`);
});

/** The visible ground at row i's sim wall on `side`, as trackside.js stands its armco: mesh.js's verge (with its skirt) or the terrain. */
function wallGround(track, ground, i, side) {
    const lateral = side * (side > 0 ? track.wallRight : track.wallLeft)[i];
    return Math.max(vergeHeight(track, i, lateral, -0.12), ground.heightAt(track.xs[i] + track.nx[i] * lateral, track.zs[i] + track.nz[i] * lateral));
}

/**
 * Where a board stands at row i on `side` by trackside.js's own constants:
 * on the armco's top rail, on the pit straight's concrete, or (a tyre wall's
 * or Tecpro's row whose wall track.js ramps down in front of the barrier,
 * where nothing stands on the wall line) on the ground.
 */
function expectedBottom(track, ground, kind, i, side) {
    if (kind === BARRIER.concrete) {
        const lateral = side * (side > 0 ? track.wallRight : track.wallLeft)[i];
        return track.ys[i] - lateral * track.bankSlope[i] + CONCRETE_WALL.top;
    }
    return wallGround(track, ground, i, side) + (kind === BARRIER.decor ? -0.1 : ARMCO.rails[1] + ARMCO.profile[ARMCO.profile.length - 1][1]);
}

/**
 * One permanent-circuit build's boards against the sim's wall and the barrier
 * drawn there. Returns the board bottoms checked per barrier kind.
 */
function checkBoardsOnBarriers(label, track, circuit, decor, ground) {
    const [mesh] = find(decor.group, (o) => o.isBatchedMesh && o.name === 'hoardings');
    const kinds = barrierKinds(track, circuit);
    // The decor barriers as drawn: the Tecpro blocks' tops, the tyre belt's top edge.
    const tops = [];
    const m4 = new THREE.Matrix4();
    for (const blocks of find(decor.group, (o) => o.isInstancedMesh && o.geometry.parameters?.depth === 2.8)) {
        for (let k = 0; k < blocks.count; k++) {
            blocks.getMatrixAt(k, m4);
            tops.push(new THREE.Vector3().setFromMatrixPosition(m4).add(UP));
        }
    }
    for (const belt of find(decor.group, (o) => o.isBatchedMesh && o.material.side === THREE.FrontSide && o.material.vertexColors && o.material.roughness === 0.7)) {
        const position = belt.geometry.attributes.position;
        for (let id = 0; id < belt._geometryCount; id++) {
            const range = belt.getGeometryRangeAt(id);
            // wallGeometry: the bottom, then the top of every row.
            for (let v = range.vertexStart + 1; v < range.vertexStart + range.vertexCount; v += 2) {
                tops.push(new THREE.Vector3().fromBufferAttribute(position, v));
            }
        }
    }
    const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
    // They stand on what is seen: where the land falls away under the verge's skirt they had gone with it (W7N, up to 15 m).
    for (let n = 0; n < tops.length; n += 5) {
        const top = tops[n];
        let [row, away] = [0, Infinity];
        for (let i = 0; i < track.count; i++) {
            const d = (top.x - track.xs[i]) ** 2 + (top.z - track.zs[i]) ** 2;
            [row, away] = d < away ? [i, d] : [row, away];
        }
        const lateral = (top.x - track.xs[row]) * track.nx[row] + (top.z - track.zs[row]) * track.nz[row];
        const out = Math.abs(lateral) - track.halfWidths[row];
        if (out > 8 && out < 9.2) {
            // The lowest of the rows round it: where a climb bends, another row than its own is the nearest.
            const above = top.y - Math.min(...Array.from({ length: 11 }, (_, k) => vergeHeight(track, (row + k - 5 + track.count) % track.count, lateral, -0.12)));
            assert.ok(above > 0.25, `${label}: a barrier at ${row * track.spacing} m shows ${above.toFixed(2)} m of itself`);
        }
    }
    // A tyre wall's belt face, or a Tecpro block's, beyond the track edge.
    const face = circuit.runoff === 'asphalt' ? 8.4 : 8.25;
    const counts = { armco: 0, concrete: 0, decor: 0, ground: 0 };
    for (const board of trackBoards(mesh)) {
        const table = board.side > 0 ? kinds.right : kinds.left;
        const wall = board.side > 0 ? track.wallRight : track.wallLeft;
        board.meters.forEach((m, k) => {
            const behind = board.lateral[k] - lerpRows(track, m, (r) => wall[r]);
            assert.ok(Math.abs(behind - 0.3) < 2e-3, `${label}: a board at ${m.toFixed(0)} m stands ${behind.toFixed(2)} m from the sim's wall`);
        });
        // One barrier per board, the one at its centre row; the board rises
        // with the track from there, so it never hangs askew over a change.
        const c = ((Math.round((board.meters[0] + 3) / track.spacing) % track.count) + track.count) % track.count;
        const bottom = board.bottom.map((corner, k) => corner.y - lerpRows(track, board.meters[k], (r) => track.ys[r]) + track.ys[c]);
        assert.ok(Math.abs(bottom[0] - bottom[1]) < 1e-3, `${label}: the board at ${board.meters[0].toFixed(0)} m hangs askew`);
        const y = bottom[0];
        if (table[c] === BARRIER.decor && wall[c] - track.halfWidths[c] > face - 0.01) {
            const centre = board.bottom[0].clone().lerp(board.bottom[1], 0.5);
            const drawn = tops.reduce((best, q) => (flat(q, centre) < flat(best, centre) ? q : best));
            // Within a row on the outside of a hairpin, where the rows fan out to ~8 m.
            assert.ok(flat(drawn, centre) < 8, `${label}: no ${circuit.runoff} barrier under the board at ${board.meters[0].toFixed(0)} m`);
            // Where the ground under the barrier leaves the land for the verge's skirt (decor.js BARRIER_SUNK) its top slopes: the block next to the nearest counts too.
            const off = Math.min(...tops.filter((q) => flat(q, centre) < flat(drawn, centre) + 3).map((q) => Math.abs(y - q.y)));
            assert.ok(off < 0.3, `${label}: the board at ${board.meters[0].toFixed(0)} m stands at ${y.toFixed(3)}, the barrier's top is at ${drawn.y.toFixed(3)}`);
            counts.decor++;
        } else {
            // A tyre wall's or Tecpro's row whose wall track.js ramps down in
            // front of the barrier: nothing stands on the wall line, the board stands on the ground.
            const kind = ['armco', 'armco', 'concrete', 'ground'][table[c]];
            const expected = expectedBottom(track, ground, table[c], c, board.side);
            assert.ok(Math.abs(y - expected) < 2e-3, `${label}: the board at ${board.meters[0].toFixed(0)} m stands at ${y.toFixed(3)}, on the ${kind} it should be at ${expected.toFixed(3)}`);
            counts[kind]++;
        }
    }
    return counts;
}

check('no board inside the drivable corridor: on a permanent circuit every board stands 0.3 m behind the sim\'s wall on the barrier\'s top (armco, concrete, Tecpro, tyre belt)', () => {
    const totals = { armco: 0, concrete: 0, decor: 0, ground: 0 };
    for (const build of builds) {
        const { track, circuit, decor } = build;
        if (circuit.streetWalls) {
            // On the wall itself, behind its face.
            const [mesh] = find(decor.group, (o) => o.isBatchedMesh && o.name === 'hoardings');
            for (const board of trackBoards(mesh)) {
                const wall = board.side > 0 ? track.wallRight : track.wallLeft;
                board.meters.forEach((m, k) => assert.ok(board.lateral[k] > lerpRows(track, m, (r) => wall[r]), `${tag(build)}: a street board inside the wall at ${m.toFixed(0)} m`));
            }
            continue;
        }
        const counts = checkBoardsOnBarriers(tag(build), track, circuit, decor, sampler);
        for (const key in totals) {
            totals[key] += counts[key];
        }
    }
    // A terrain sunk far below the verge: the armco stands on the verge's skirt, and so do the boards.
    for (const slug of ['monza', 'silverstone'].filter((name) => slugs.includes(name))) {
        const deep = { heightAt: () => -1000 };
        const circuit = circuitFor(slug);
        const track = prepareTrack(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')), circuit);
        checkBoardsOnBarriers(`${slug}/deep terrain`, track, circuit, buildCircuitDecor(track, circuit, deep, { lowPower: true }), deep);
    }
    console.log(`   boards on armco ${totals.armco}, concrete ${totals.concrete}, Tecpro or tyre belt ${totals.decor}, the ground in front of one ${totals.ground}`);
    assert.ok((totals.armco > 1000 && totals.decor > 1000 && totals.ground > 100 && totals.concrete > 0) || !fullRun, JSON.stringify(totals));
});

check('the footbridge band: brand boards on both deck faces, in the hoardings batch', () => {
    let bridges = 0;
    for (const build of builds) {
        const footprint = build.decor.overheadOccluders.find((f) => Math.abs(f.halfAlong - 1.3) < 1e-6);
        if (!footprint) {
            assert.ok(build.circuit.streetWalls || !build.decor.group.children.some((o) => o.userData?.overheadOccluder && o.isMesh && o.geometry.attributes.color), `${tag(build)}: a footbridge without its footprint`);
            continue;
        }
        bridges++;
        const [mesh] = find(build.decor.group, (o) => o.isBatchedMesh && o.name === 'hoardings');
        const faces = { '-1': 0, 1: 0 };
        for (const tri of batchTriangles(mesh)) {
            if (isBack(tri)) {
                continue;
            }
            const dx = tri.centre.x - footprint.x;
            const dz = tri.centre.z - footprint.z;
            const along = dx * footprint.dirX + dz * footprint.dirZ;
            const across = Math.abs(dx * footprint.dirZ - dz * footprint.dirX);
            if (Math.abs(Math.abs(along) - 1.34) < 0.01 && across < footprint.halfAcross && tri.centre.y > footprint.bottom - 0.01 && tri.centre.y < footprint.bottom + 0.91) {
                // The face looks away from the deck, out along ±t.
                assert.ok(Math.sign(along) === Math.sign(tri.normal.x * footprint.dirX + tri.normal.z * footprint.dirZ), `${tag(build)}: band faces into the deck`);
                faces[Math.sign(along)]++;
            }
        }
        assert.ok(faces[-1] >= 8 && faces[1] >= 8, `${tag(build)}: band triangles ${JSON.stringify(faces)}`);
    }
    // Most permanent circuits have one (both tiers count).
    assert.ok(bridges >= (fullRun ? 10 : 0), `${bridges} footbridges`);
});

check('garage numbers read the right way round on both pit sides, each plate over the viewer\'s left door edge', () => {
    const sides = new Set();
    for (const build of builds) {
        const [facade] = find(build.decor.group, (o) => o.isMesh && o.material?.alphaTest === 0.5 && o.material.map && o.material.emissiveMap && !o.isInstancedMesh);
        if (!facade) {
            continue;
        }
        const tris = triangles(facade.geometry, 0, facade.geometry.index.count, facade.matrixWorld);
        const handed = Math.sign(tris.reduce((sum, tri) => sum + tri.du.dot(viewerRight(tri.normal)), 0));
        assert.ok(handed !== 0);
        const canvas = facade.material.map.image;
        const numbers = canvas.calls.filter((c) => c.op === 'text' && /^\d+$/.test(c.text));
        const plates = canvas.calls.filter((c) => c.op === 'rect' && c.style === '#1b1d22');
        assert.ok(numbers.length > 5 && numbers.length === plates.length, `${tag(build)}: ${numbers.length} numbers`);
        numbers.forEach((number, b) => {
            assert.equal(number.sx * handed, 1, `${tag(build)}: bay ${number.text} reads mirrored`);
            // Canvas x is u. Bay b spans b·6 m … (b+1)·6 m; the plate (0.9 m)
            // must sit on the viewer's left half: against u when u runs to the right.
            const plate = plates[b];
            const ppm = plate.w / 0.9;
            const bayCentre = (b * 6 + 3) * ppm;
            assert.equal(Math.sign(plate.x + plate.w / 2 - bayCentre), -handed, `${tag(build)}: plate ${number.text} on the viewer's right`);
            assert.ok(Math.abs(number.x - (plate.x + plate.w / 2)) < 0.5, `${tag(build)}: number ${number.text} off its plate`);
        });
        sides.add(handed);
    }
    if (fullRun) {
        assert.equal(sides.size, 2, 'both facade handednesses met (left and right pits)');
    }
});

check('brand: Падок with the logo\'s red dot, padok.bg, ПРОГНОЗИ and the tricolour on the boards; the gantry carries the logo and the Cyrillic place name; no "F1" in any text', () => {
    assert.deepEqual(BRAND_WORDS, ['Падок', 'padok.bg', 'ПРОГНОЗИ']);
    for (const build of builds) {
        const texts = build.canvases.flatMap((canvas) => canvas.calls.filter((c) => c.op === 'text'));
        for (const text of texts) {
            assert.ok(!/F1|Ф1|FORMULA|ФОРМУЛА/i.test(text.text), `${tag(build)}: "${text.text}"`);
        }
        const [mesh] = find(build.decor.group, (o) => o.isBatchedMesh && o.name === 'hoardings');
        const atlas = mesh.material.map.image.calls;
        for (const word of BRAND_WORDS) {
            assert.ok(atlas.some((c) => c.op === 'text' && c.text === word), `${tag(build)}: ${word}`);
        }
        const dots = atlas.filter((c) => c.op === 'arc' && c.style === '#d42a26');
        assert.equal(dots.length, atlas.filter((c) => c.op === 'text' && c.text === 'Падок').length, 'one red dot per logo board');
        for (const colour of ['#ffffff', '#00966e', '#d62612']) {
            assert.ok(atlas.some((c) => c.op === 'rect' && c.style === colour && c.h === 32), `${tag(build)}: tricolour ${colour}`);
        }
        const gantry = build.canvases.find((canvas) => canvas.width === 1024 && canvas.height === 128);
        const logo = gantry.calls.find((c) => c.op === 'text');
        // The place in Cyrillic, as on the hoardings: never the official name (sponsors, trademarks).
        assert.equal(logo.text, `Падок   ${circuitNameBg(build.slug)}`, `${tag(build)}: gantry`);
        assert.ok(!/[A-Za-z]/.test(logo.text) && circuitNameBg(build.slug) !== BRAND_WORDS[1], `${tag(build)}: gantry "${logo.text}"`);
        assert.ok(gantry.calls.some((c) => c.op === 'arc' && c.style === '#d42a26'), `${tag(build)}: gantry dot`);
    }
});

check('the gantry board faces the arriving cars and reads left to right', () => {
    for (const build of builds.filter((b) => !b.lowPower)) {
        const [banner] = find(build.decor.group, (o) => o.isMesh && o.material?.emissiveMap && o.material.color?.getHex() === 0 && o.geometry.type === 'PlaneGeometry');
        const tris = triangles(banner.geometry, 0, banner.geometry.index.count, banner.matrixWorld);
        const i = nearestRow(build.track, tris[0].centre.x, tris[0].centre.z);
        for (const tri of tris) {
            assert.ok(tri.normal.x * build.track.tx[i] + tri.normal.z * build.track.tz[i] < -0.9, `${tag(build)}: gantry faces away`);
            assert.ok(tri.du.dot(viewerRight(tri.normal)) > 0, `${tag(build)}: gantry mirrored`);
        }
    }
});

check('concrete walls: darker tone, faint normal, a dark joint every 3 m on the track side; the pit wall shares the exported materials', () => {
    const top = new THREE.Color(0x9b9d9a);
    for (const build of builds) {
        const walls = wallMaterialsOf(build.decor.group);
        assert.equal(walls, build.decor.wallMaterials);
        assert.equal(walls.concrete.normalMap ? walls.concrete.normalScale.x : 0.12, 0.12);
        assert.equal(Boolean(walls.concrete.normalMap), !build.lowPower, 'detail maps on desktop only');
        for (const key of ['type', 'vertexColors', 'side', 'normalMap', 'roughnessMap', 'map', 'transparent', 'alphaTest']) {
            assert.equal(walls.steel[key], walls.concrete[key], `steel shares the concrete's ${key} (one program)`);
        }
        // Galvanised, not chrome: at 0.6 the shaded armco mirrored the blue sky (W1 review, lens).
        assert.ok(walls.steel.metalness > 0 && walls.steel.metalness <= 0.3, `steel metalness ${walls.steel.metalness}`);
        assert.ok(walls.steel.roughness >= 0.5, `steel roughness ${walls.steel.roughness}`);
        const [pitWall] = find(build.decor.group, (o) => o.isMesh && !o.isBatchedMesh && o.material === walls.concrete);
        assert.ok(pitWall, `${tag(build)}: the pit wall uses WallMaterials.concrete`);
        assert.ok(find(build.decor.group, (o) => o.isMesh && o.material === walls.fence).length === 1, `${tag(build)}: the pit fence uses WallMaterials.fence`);
        const colour = pitWall.geometry.attributes.color;
        const lateral = pitWall.geometry.attributes.aLateral;
        let tops = 0;
        let joints = 0;
        let wallLateral = 0;
        for (let v = 0; v < colour.count; v++) {
            if (Math.abs(colour.getX(v) - top.r) < 1e-4) {
                tops++;
                wallLateral = lateral.getX(v);
            }
        }
        for (let v = 0; v < colour.count; v++) {
            if (colour.getX(v) < 0.06) {
                joints++;
            }
        }
        const lengthM = (tops - 1) * build.track.spacing;
        assert.ok(tops > 10, `${tag(build)}: wall vertices`);
        assert.ok(Math.abs(joints / 4 - lengthM / 3) <= 2, `${tag(build)}: ${joints / 4} joints on ${lengthM} m`);
        // On the track side: every joint vertex closer to the centreline than the wall.
        const position = pitWall.geometry.attributes.position;
        for (let v = 0; v < colour.count; v++) {
            if (colour.getX(v) < 0.06) {
                const i = nearestRow(build.track, position.getX(v), position.getZ(v));
                const offset = (position.getX(v) - build.track.xs[i]) * build.track.nx[i] + (position.getZ(v) - build.track.zs[i]) * build.track.nz[i];
                assert.ok(Math.abs(offset) < Math.abs(wallLateral) - 0.01 && Math.abs(offset) > Math.abs(wallLateral) - 0.1, `${tag(build)}: joint at ${offset.toFixed(3)} vs wall ${wallLateral.toFixed(3)}`);
                break;
            }
        }
    }
});

check('street walls (BatchedMesh chunks) carry the joints too; concreteWallGeometry is self-consistent', () => {
    const street = builds.filter((b) => b.circuit.streetWalls);
    assert.ok(street.length >= 2 || !fullRun, 'street circuits in the run');
    for (const build of street) {
        const batches = find(build.decor.group, (o) => o.isBatchedMesh && o.material.vertexColors && o.material.side === THREE.DoubleSide && !o.material.map);
        const colours = batches.flatMap((mesh) => {
            const colour = mesh.geometry.attributes.color;
            const out = [];
            for (let v = 0; v < colour.count; v += 7) {
                out.push(colour.getX(v));
            }
            return out;
        });
        assert.ok(colours.some((c) => c > 0 && c < 0.06), `${tag(build)}: street-wall joints`);
    }
    const { track } = builds[0];
    for (const [from, to, offset] of [[0, 30, 9], [-7, 25, -9], [113, 233, (row, i) => -(track.halfWidths[i] + 1.45)]]) {
        const geometry = concreteWallGeometry(track, from, to, offset, 1.0);
        const wall = wallGeometry(track, from, to, offset, 1.0, 0x9b9d9a, 0x7c7f80, -0.35, { uvTile: 2 });
        const w = wall.attributes.position.count;
        const joints = (geometry.attributes.position.count - w) / 4;
        const first = Math.ceil((from * track.spacing) / 3);
        assert.equal(joints, Math.ceil((to * track.spacing) / 3) - first, `one joint every 3 m of [${from}, ${to}) rows`);
        // The wall's own vertices and triangles come first, unchanged.
        for (const key of ['position', 'normal', 'uv', 'color', 'aLateral', 'aAlong', 'aHalfWidth']) {
            assert.ok(geometry.attributes[key].array.subarray(0, w * wall.attributes[key].itemSize).every((v, k) => v === wall.attributes[key].array[k]), `wall ${key}`);
        }
        assert.deepEqual([...geometry.index.array.subarray(0, wall.index.count)], [...wall.index.array]);
        // Each joint: the dark colour, its lap metres, and the normal three
        // computes for it (to float32 noise: a 6 cm quad hundreds of metres
        // from the origin), horizontal and unit length.
        const normals = geometry.clone();
        normals.computeVertexNormals();
        for (let v = w; v < w + joints * 4; v++) {
            assert.ok(geometry.attributes.color.getX(v) < 0.06, 'joint colour');
            assert.equal(geometry.attributes.aAlong.getX(v), (first + Math.floor((v - w) / 4)) * 3);
            const normal = new THREE.Vector3().fromBufferAttribute(geometry.attributes.normal, v);
            assert.ok(normal.y === 0 && Math.abs(normal.length() - 1) < 1e-6, `joint normal at vertex ${v}`);
            assert.ok(normal.dot(new THREE.Vector3().fromBufferAttribute(normals.attributes.normal, v)) > 0.99999, `joint normal at vertex ${v} against three's`);
        }
        geometry.dispose();
        wall.dispose();
    }
});

check('props behind a street wall stand on the short verge\'s skirt or the terrain, not on the old 8 m verge plane', () => {
    const { track } = builds[0];
    const i = 10;
    const half = track.halfWidths[i];
    const deep = { heightAt: () => -100 };
    const high = { heightAt: () => 100 };
    const plane = groundY(track, deep, i, half + 2.7);
    const street = { ...deep, streetVerge: () => true };
    assert.ok(Math.abs(groundY(track, street, i, half + 2.7) - (plane - 0.465 * 0.65)) < 1e-9, 'on the skirt');
    assert.equal(groundY(track, { ...high, streetVerge: () => true }, i, half + 2.7), 100, 'on the terrain where it is higher');
    assert.equal(groundY(track, street, i, half + 1.5), groundY(track, deep, i, half + 1.5), 'the flat part is unchanged');
    assert.equal(groundY(track, { ...deep, streetVerge: () => false }, i, half + 2.7), plane, 'off the short verge');
    // The marker-board poles of the real builds (sampler height -0.6): on the
    // pit side of the pit rows mesh.js keeps the full verge (loweredVergeRows),
    // so the poles there stand on the verge plane, everywhere else on the skirt.
    let pitSide = 0;
    let skirt = 0;
    for (const build of builds.filter((b) => b.circuit.streetWalls)) {
        const poles = find(build.decor.group, (o) => o.isInstancedMesh && o.geometry.parameters?.height === 1.5);
        assert.equal(poles.length, 1, `${tag(build)}: marker-board poles`);
        const { track: t, decor } = build;
        const pit = decor.pitRange;
        const m = new THREE.Matrix4();
        const p = new THREE.Vector3();
        for (let k = 0; k < poles[0].count; k++) {
            poles[0].getMatrixAt(k, m);
            p.setFromMatrixPosition(m);
            // The pole's own row: on its normal at half + 2.7 (the nearest
            // centreline point can be another part of a tight street circuit).
            const row = t.xs.findIndex((x, r) => {
                const dx = p.x - x;
                const dz = p.z - t.zs[r];
                return Math.abs(dx * t.tx[r] + dz * t.tz[r]) < 0.01 && Math.abs(Math.abs(dx * t.nx[r] + dz * t.nz[r]) - t.halfWidths[r] - 2.7) < 0.01;
            });
            assert.ok(row >= 0, `${tag(build)}: pole ${k} off its row`);
            const offset = (p.x - t.xs[row]) * t.nx[row] + (p.z - t.zs[row]) * t.nz[row];
            const inPit = offset * pit.sign > 0 && (row - pit.from + t.count) % t.count <= pit.to - pit.from;
            const expected = groundY(t, inPit ? sampler : { ...sampler, streetVerge: () => true }, row, offset);
            assert.ok(Math.abs(p.y - expected) < 2e-3, `${tag(build)}: pole ${k} at row ${row} (${inPit ? 'pit side' : 'street verge'}) y ${p.y.toFixed(3)} vs ${expected.toFixed(3)}`);
            if (inPit) {
                pitSide++;
            } else if (Math.abs(offset) > t.halfWidths[row] + 2.05) {
                skirt++;
            }
        }
    }
    assert.ok((pitSide > 0 && skirt > 0) || !fullRun, `poles checked: ${pitSide} on the pit side, ${skirt} on the skirt`);
});

check('pit-wall monitors face the pit lane; the screen glows only at night', () => {
    for (const build of builds) {
        const [screens] = find(build.decor.group, (o) => o.isInstancedMesh && o.material.emissive?.getHex() === 0x9fb4ff);
        assert.ok(screens, `${tag(build)}: monitors`);
        const night = build.circuit.atmosphere?.night === true || (build.circuit.look?.preset === 'night');
        assert.equal(screens.material.emissiveIntensity, night ? 2.5 : 0, `${tag(build)}: emissive`);
        const matrix = new THREE.Matrix4();
        const facing = new THREE.Vector3();
        const where = new THREE.Vector3();
        for (let k = 0; k < screens.count; k += Math.max(1, Math.floor(screens.count / 5))) {
            screens.getMatrixAt(k, matrix);
            facing.set(0, 0, 1).transformDirection(matrix);
            where.setFromMatrixPosition(matrix);
            const i = nearestRow(build.track, where.x, where.z);
            const out = (where.x - build.track.xs[i]) * facing.x + (where.z - build.track.zs[i]) * facing.z;
            assert.ok(out > 0, `${tag(build)}: monitor ${k} faces the track`);
        }
        assert.equal(screens.geometry.type, 'PlaneGeometry', 'only the screen face glows');
    }
});

const isSausageKerb = (o) => o.isInstancedMesh && o.material.roughness === 0.55 && o.material.metalness === 0.05;

check('sausage kerbs: rounded segments along the kerb line with 0.3 m joints; Monza yellow with dark chevrons, same material settings', () => {
    for (const build of builds.filter((b) => b.circuit.sausageKerbs)) {
        assert.equal(find(build.decor.group, isSausageKerb).length, 0, `${tag(build)}: no kerb is built twice, in decor and in sausageKerbs.js`);
        const group = new THREE.Group();
        addSausageKerbs(group, build.track, !build.lowPower);
        const kerbs = group.children;
        assert.ok(kerbs.length >= 1, `${tag(build)}: kerbs`);
        const monza = build.slug === 'monza';
        assert.equal(kerbs.length, monza ? 2 : 1, `${tag(build)}: meshes`);
        const [body, chevrons] = kerbs;
        assert.equal(body.material.color.getHex(), monza ? 0xeab71c : 0xe07b1a);
        if (chevrons) {
            assert.equal(chevrons.material.color.getHex(), 0x1c1c1f);
            assert.equal(chevrons.count, body.count);
            const a = new THREE.Matrix4();
            const b = new THREE.Matrix4();
            for (let k = 0; k < body.count; k++) {
                body.getMatrixAt(k, a);
                chevrons.getMatrixAt(k, b);
                assert.ok(a.equals(b), 'chevrons ride on their segment');
            }
        }
        for (const mesh of kerbs) {
            assert.ok(!mesh.material.map && !mesh.material.vertexColors && !mesh.instanceColor, 'the old kerb program');
        }
        body.geometry.computeBoundingBox();
        const box = body.geometry.boundingBox;
        assert.ok(Math.abs(box.max.z - box.min.z - 2.4) < 0.01 && Math.abs(box.max.x - box.min.x - 0.5) < 0.02 && Math.abs(box.max.y - box.min.y - 0.32) < 0.02, `${tag(build)}: ${box.min.toArray()} ${box.max.toArray()}`);
        // Chords of the kerb line between rows, 0.3 m short: the next segment
        // starts 0.3 m after this one ends (less where consecutive chords turn).
        const ends = [];
        const m = new THREE.Matrix4();
        for (let k = 0; k < body.count; k++) {
            body.getMatrixAt(k, m);
            ends.push([new THREE.Vector3(0, 0, -1.2).applyMatrix4(m), new THREE.Vector3(0, 0, 1.2).applyMatrix4(m)]);
        }
        const gaps = ends.slice(1).map(([start], k) => start.distanceTo(ends[k][1])).filter((d) => d < 2);
        assert.ok(gaps.length > 3 && gaps.every((d) => d > 0.1 && d < 0.31), `${tag(build)}: gaps ${gaps.map((d) => d.toFixed(2))}`);
        if (build.slug === 'monza' && build.lowPower) {
            console.log(`   monza: ${body.count} kerb segments, ${body.geometry.index.count / 3 + (chevrons ? chevrons.geometry.index.count / 3 : 0)} triangles each`);
        }
    }
});

check('sausage kerbs come with the barriers, in their chunk (trackside.js alone imports them), on the circuits that have them only: no shadow on phones, one depth material of their own kind, disposed with the track', () => {
    const importers = readdirSync('resources/js/game').filter((file) => file.endsWith('.js') && readFileSync(`resources/js/game/${file}`, 'utf8').includes('./sausageKerbs.js'));
    assert.deepEqual(importers, ['trackside.js'], 'imported by the Game chunk they are back in it');
    for (const { slug, circuit, track, lowPower, decor } of builds.filter((b) => b.circuit.sausageKerbs || b.slug === slugs.at(-1))) {
        const root = new THREE.Group().add(decor.group);
        const disposables = [];
        root.userData = { disposables, pitRange: decor.pitRange };
        attachTrackside(root, track, circuit, lowPower);
        const kerbs = find(root, isSausageKerb);
        assert.equal(kerbs.length, circuit.sausageKerbs ? (slug === 'monza' ? 2 : 1) : 0, slug);
        assert.ok(kerbs.every((mesh) => mesh.parent.name === 'trackside' && mesh.castShadow === !lowPower), `${slug}: ${lowPower ? 'phones cast no shadow of them' : 'they cast one'}`);
        const depths = new Set(kerbs.map((mesh) => mesh.customDepthMaterial));
        assert.ok([...depths].every((material) => material?.name === 'shadow-depth-instanced' && disposables.includes(material)), `${slug}: the shadow pass keeps its programs apart`);
        root.remove(decor.group);
    }
});

// ── The whole track group on its real ground (step 7 W6) ─────────────────

/** Index.vue's automatic quality on a phone and its High preset, as far as the track group reads them. */
const PHONE = { adaptive: true, postFx: false, shadows: 'low', csmQuality: 'low', ao: false, particles: 0.5, dpr: 1.5 };
const HIGH = { adaptive: false, postFx: true, shadows: 'high', csmQuality: 'high', ao: true, particles: 1, dpr: 1 };

/** The track group as Game builds it, with the chunks that bring what the TV director looks round. */
function sceneOf(slug, lowPower) {
    const circuit = circuitFor(slug);
    const data = JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));
    const track = prepareTrack(data, circuit);
    const group = buildTrackMeshes(track, circuit, { lowPower, quality: lowPower ? PHONE : HIGH, look: circuit.look, visualsV2: true, landmarks: data.landmarks });
    if (circuit.atmosphere.night) {
        attachTrackside(group, track, circuit, lowPower, lowPower, data.landmarks);
        if (circuit.landmark) {
            attachDressing(group, track, circuit, lowPower);
        }
        addSightTags(group, track, circuit);
    }
    group.updateMatrixWorld(true);
    return { slug, circuit, track, group, lowPower, scenery: data.landmarks.scenery ?? [], decor: group.children[0], tag: `${slug}/${lowPower ? 'phone' : 'desktop'}` };
}

/** Height of the plane through three points at (x, z), null outside their triangle. */
function heightIn(a, b, c, x, z) {
    const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
    const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
    return u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6 ? u * a[1] + v * b[1] + (1 - u - v) * c[1] : null;
}

const cornersOf = (geometry, t) => [0, 1, 2].map((k) => {
    const v = geometry.index.getX(t + k);
    return [geometry.attributes.position.getX(v), geometry.attributes.position.getY(v), geometry.attributes.position.getZ(v)];
});

/** The verge's triangles (mesh.js ribbonGeometry: rows closed by a repeat, the left half first) by the row they start at and the side. */
function vergeByRow(geometry, count) {
    const quads = geometry.index.count / 12 / count; // two triangles a quad, two sides
    return (row, side) => Array.from({ length: quads * 2 }, (_, k) => cornersOf(geometry, ((side > 0 ? count : 0) + row) * quads * 6 + k * 3));
}

const scenes = slugs.map((slug) => sceneOf(slug, true));

/** A road surface's triangle faces up, unless the strip folds back over itself inside a tight bend. */
const facesUp = ([a, b, c]) => (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) > 0;

check('run-off: gravel lies 4 cm over the verge at every row (asphalt 11.6); it keeps to the ground of its own row, no grass comes through it but where the verge folds inside a chicane, and no land', () => {
    let strips = 0;
    const folds = [];
    for (const { slug, group, track } of scenes) {
        const { surfaces, sampler: ground } = group.userData;
        const material = surfaces.gravel ?? surfaces.runoff;
        if (!material) {
            continue;
        }
        strips++;
        const [strip] = find(group, (o) => o.material === material);
        const [verge] = find(group, (o) => o.material === surfaces.grass);
        const grass = vergeByRow(verge.geometry, track.count);
        const wrap = (row) => ((row % track.count) + track.count) % track.count;
        const { position, aLateral, aAlong } = strip.geometry.attributes;
        for (let v = 0; v < position.count; v++) {
            const over = position.getY(v) - vergeHeight(track, wrap(Math.round(aAlong.getX(v) / track.spacing)), aLateral.getX(v), -0.12);
            assert.ok(Math.abs(over - (surfaces.gravel ? 0.04 : 0.116)) < 1e-3, `${slug}: the strip at ${aAlong.getX(v)} m lies ${(over * 100).toFixed(1)} cm over the verge`);
            for (let n = -12; n <= 12; n++) {
                const row = wrap(Math.round(aAlong.getX(v) / track.spacing) + n);
                const apart = Math.hypot(position.getX(v) - track.xs[row], position.getZ(v) - track.zs[row]);
                assert.ok(apart > Math.abs(aLateral.getX(v)) - 0.01, `${slug}: the strip at ${aAlong.getX(v)} m reaches ${Math.abs(aLateral.getX(v)).toFixed(1)} m out, into the ground of row ${row}`);
            }
        }
        const N = 5;
        const folded = new Set();
        for (let t = 0; t < strip.geometry.index.count; t += 3) {
            const corners = cornersOf(strip.geometry, t);
            const vertices = [0, 1, 2].map((k) => strip.geometry.index.getX(t + k));
            const row = Math.round(Math.min(...vertices.map((v) => aAlong.getX(v))) / track.spacing);
            const blades = [-1, 0, 1].flatMap((d) => grass(wrap(row + d), aLateral.getX(vertices[0])));
            const flat = [corners, ...blades].every(facesUp);
            if (!flat) {
                folded.add(wrap(row) * track.spacing);
            }
            for (let i = 0; i <= N; i++) {
                for (let j = 0; i + j <= N; j++) {
                    const [x, y, z] = [0, 1, 2].map((k) => (corners[0][k] * i + corners[1][k] * j + corners[2][k] * (N - i - j)) / N);
                    assert.ok(ground.drawnHeightAt(x, z) < y, `${slug}: land comes through the run-off at ${wrap(row) * track.spacing} m`);
                    const over = flat ? Math.max(...blades.map((blade) => heightIn(...blade, x, z) ?? -Infinity)) - y : -1;
                    assert.ok(over < 0, `${slug}: grass comes ${(over * 100).toFixed(1)} cm through the run-off at ${wrap(row) * track.spacing} m`);
                }
            }
        }
        if (folded.size > 0) {
            folds.push(`${slug} ${[...folded].join(' ')}`);
        }
    }
    console.log(`   ${strips} circuits with run-off; it or its verge folds at ${folds.join(' m, ') || 'none'} m`);
    assert.ok(strips >= 18 || !fullRun, `${strips} circuits`);
});

/** For a point: the row of the lap whose asphalt lies under it, and how far under; null beside every road. */
function roadUnder(track) {
    const cells = new Map();
    const key = (x, z) => Math.floor(x / 12) * 65536 + Math.floor(z / 12);
    track.xs.forEach((x, i) => cells.set(key(x, track.zs[i]), [...(cells.get(key(x, track.zs[i])) ?? []), i]));
    return (x, y, z, margin = 0) => {
        for (const dx of [-12, 0, 12]) {
            for (const dz of [-12, 0, 12]) {
                for (const i of cells.get(key(x + dx, z + dz)) ?? []) {
                    const [ex, ez] = [x - track.xs[i], z - track.zs[i]];
                    const lateral = ex * track.nx[i] + ez * track.nz[i];
                    if (Math.abs(ex * track.tx[i] + ez * track.tz[i]) <= track.spacing / 2 && Math.abs(lateral) <= track.halfWidths[i] + margin) {
                        return { row: i, gap: y - track.ys[i] + lateral * track.bankSlope[i] };
                    }
                }
            }
        }
        return null;
    };
}

check('nothing of decor hangs 0.25 to 8 m over a road, but the start gantry, the footbridge, the crossover deck and the tunnel built across it', () => {
    const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const q = new THREE.Vector3();
    const m = new THREE.Matrix4();
    for (const { slug, track, circuit, decor, group } of scenes) {
        const under = roadUnder(track);
        const gantryRow = Math.round(6 / track.spacing);
        const { helicopter, overheadOccluders } = group.userData;
        const across = (x, z) => overheadOccluders.some((f) => Math.abs((x - f.x) * f.dirX + (z - f.z) * f.dirZ) <= f.halfAlong + 0.5);
        decor.traverse((object) => {
            if (!object.isMesh || object.userData.overheadOccluder) {
                return;
            }
            for (let parent = object; parent; parent = parent.parent) {
                if (parent === helicopter) {
                    return;
                }
            }
            const { index, attributes: { position } } = object.geometry;
            for (let k = 0; k < (object.isInstancedMesh ? object.count : 1); k++) {
                if (object.isInstancedMesh) {
                    object.getMatrixAt(k, m);
                    m.premultiply(object.matrixWorld);
                } else {
                    m.copy(object.matrixWorld);
                }
                for (let t = 0; t < (index ?? position).count; t += 3) {
                    p.forEach((corner, c) => corner.fromBufferAttribute(position, index ? index.getX(t + c) : t + c).applyMatrix4(m));
                    const steps = Math.min(10, Math.ceil(Math.max(p[0].distanceTo(p[1]), p[1].distanceTo(p[2]), p[2].distanceTo(p[0])) / 1.5));
                    for (let a = 0; a <= steps; a++) {
                        for (let b = 0; a + b <= steps; b++) {
                            q.set(0, 0, 0).addScaledVector(p[0], a / steps).addScaledVector(p[1], b / steps).addScaledVector(p[2], 1 - (a + b) / steps);
                            const road = under(q.x, q.y, q.z);
                            if (!road || road.gap < 0.25 || road.gap > 8) {
                                continue;
                            }
                            const metres = road.row * track.spacing;
                            const tunnel = circuit.tunnel && metres >= circuit.tunnel.from - 1 && metres <= circuit.tunnel.to + 1;
                            assert.ok(tunnel || road.row <= gantryRow + 1 || across(q.x, q.z), `${slug}: ${object.name || object.geometry.type} hangs ${road.gap.toFixed(1)} m over the road at ${metres} m`);
                        }
                    }
                }
            }
        });
    }
});

/** Monaco's harbour road runs ten metres under the pits: how deep the garage building is there, front to back; 11.4 m elsewhere. */
const GARAGE_DEPTH = { monaco: 2.9 };
check('pit buildings: none stands over another part of the lap or within 3.4 m of its road, none hangs in the air (its walls or masonry reach the drawn ground), the TV director hears of it as it is drawn, and the garages fit into it', () => {
    const hanging = [];
    for (const { slug, track, group } of scenes) {
        const { sampler: ground } = group.userData;
        const [from, to, front, back, height, laneY] = group.children[0].userData.sightRecords.pitBuilding;
        assert.ok(Math.abs(Math.abs(back - front) - (GARAGE_DEPTH[slug] ?? 11.4)) < 1e-9, `${slug}: ${Math.abs(back - front).toFixed(2)} m deep`);
        const under = roadUnder(track);
        const at = (row, offset) => {
            const i = ((row % track.count) + track.count) % track.count;
            return [track.xs[i] + track.nx[i] * offset, laneY(row, i, offset), track.zs[i] + track.nz[i] * offset];
        };
        for (let row = from; row <= to; row++) {
            for (let k = 0; k <= 6; k++) {
                const [x, y, z] = at(row, front + ((back - front) * k) / 6);
                assert.equal(under(x, y, z, 3.4), null, `${slug}: the pit building stands over the road or its edge at row ${row}`);
            }
        }
        const [body] = find(group.children[0].children[0], (o) => o.isMesh && o.material.metalness === 0.05 && o.material.vertexColors);
        const { position } = body.geometry.attributes;
        let top = -Infinity;
        for (let row = from; row <= to; row++) {
            const [x, lane, z] = at(row, back);
            let low = Infinity;
            for (let v = 0; v < position.count; v++) {
                if (Math.hypot(position.getX(v) - x, position.getZ(v) - z) < 0.06) {
                    low = Math.min(low, position.getY(v));
                    top = Math.max(top, position.getY(v) - lane);
                }
            }
            const air = low - ground.drawnHeightAt(x, z);
            if (air > -0.2) {
                hanging.push([slug, row, air]);
            }
        }
        assert.ok(Math.abs(top - height) < 0.01, `${slug}: ${top.toFixed(2)} m high`);
        // The bays: every corner of their shells lies between the front and the back wall.
        const [shells] = find(group.children[0].children[0], (o) => o.isInstancedMesh && o.material.vertexColors && o.material.side === THREE.DoubleSide);
        shells.geometry.computeBoundingBox();
        const depth = shells.geometry.boundingBox.max.z;
        assert.ok(depth > 2 && depth < Math.abs(back - front) - 0.2, `${slug}: bays ${depth.toFixed(1)} m deep`);
    }
    assert.deepEqual(hanging, [], 'back walls that end over the ground: [circuit, row, metres]');
});

// The light at Monaco times the exposure, off the sun and square to it: read off the lab's pictures of plain paints.
const MONACO_LIGHT = {
    high: { shade: [0.168, 0.23, 0.343], sun: [1.888, 1.645, 1.191] },
    phone: { shade: [0.539, 0.649, 0.753], sun: [1.322, 1.152, 0.834] },
};
/** The luminance on the screen of a dark paint under a light: the toe of three's neutral tone curve (tonemapping_pars_fragment). */
const onScreen = (paint, light) => {
    const [r, g, b] = paint.map((v, k) => v * light[k]);
    const least = Math.min(r, g, b);
    const offset = least < 0.08 ? least - 6.25 * least * least : 0.04;
    return 0.2126 * (r - offset) + 0.7152 * (g - offset) + 0.0722 * (b - offset);
};

check('Monaco\'s masonry: two tones, the lighter one at its top, turned away from the sun; on the screen stone and no black, and no lighter than the paved verge in the sun beside its ends', () => {
    const monaco = scenes.find((scene) => scene.slug === 'monaco');
    if (!monaco) {
        return;
    }
    for (const { circuit, group, track } of [monaco, sceneOf('monaco', false)]) {
        const [from, to, front, back, , laneY] = group.children[0].userData.sightRecords.pitBuilding;
        const [body] = find(group.children[0].children[0], (o) => o.isMesh && o.material.metalness === 0.05 && o.material.vertexColors);
        const tier = body.castShadow ? 'high' : 'phone';
        const { position, color } = body.geometry.attributes;
        const row = Math.round((from + to) / 2);
        const i = ((row % track.count) + track.count) % track.count;
        const lane = laneY(row, i, back);
        const tones = new Map();
        for (let v = 0; v < position.count; v++) {
            if (position.getY(v) < lane - 10) {
                const paint = [color.getX(v), color.getY(v), color.getZ(v)];
                tones.set(paint.map((c) => c.toFixed(4)).join(), paint);
            }
        }
        assert.equal(tones.size, 1, `${tier}: ${tones.size} tones at the foot`);
        const sun = sunDirectionFor(circuit);
        assert.ok((track.nx[i] * sun.x + track.nz[i] * sun.z) * Math.sign(back - front) < -0.1, `${tier}: the wall faces the sun, its tone was chosen for the shade`);
        const light = MONACO_LIGHT[tier];
        const [foot] = tones.values();
        // Its top stands at the lane, a hand's width before the building's back.
        const top = Array.from({ length: position.count }, (_, v) => v).filter((v) => Math.abs(position.getY(v) - lane) < 1.5).map((v) => [color.getX(v), color.getY(v), color.getZ(v)])
            .filter((paint) => paint.every((c, k) => c >= foot[k] && c < foot[k] * 2.2)).pop();
        assert.ok(top && top[1] > foot[1] * 1.1, `${tier}: no fall of light`);
        const land = onScreen(group.userData.surfaces.grass.color.toArray(), light.shade.map((v, k) => v + light.sun[k] * sun.y));
        for (const paint of [top, foot]) {
            const value = onScreen(paint, light.shade);
            assert.ok(value >= (body.castShadow ? 0.012 : 0.025), `${tier}: the masonry shows as ${value.toFixed(4)}: at 0.007 it was a black cut-out`);
            assert.ok(value / land <= 1.3, `${tier}: the masonry is ${(value / land).toFixed(2)} times as light as the sunlit verge at its ends`);
        }
    }
});

check('Interlagos\' masonry: one tone, and in full sun on a wall that faces it no more than twice the land\'s (Monaco\'s light: the place has no reading of its own)', () => {
    if (!scenes.some((scene) => scene.slug === 'interlagos')) {
        return;
    }
    for (const { circuit, group, track } of [sceneOf('interlagos', true), sceneOf('interlagos', false)]) {
        const [from, to, front, back, , laneY] = group.children[0].userData.sightRecords.pitBuilding;
        const [body] = find(group.children[0].children[0], (o) => o.isMesh && o.material.metalness === 0.05 && o.material.vertexColors);
        const light = MONACO_LIGHT[body.castShadow ? 'high' : 'phone'];
        const { position, color } = body.geometry.attributes;
        const sun = sunDirectionFor(circuit);
        const i = ((Math.round((from + to) / 2) % track.count) + track.count) % track.count;
        const facing = Math.max(0, (track.nx[i] * sun.x + track.nz[i] * sun.z) * Math.sign(back - front));
        const lowest = Math.min(...Array.from({ length: to - from + 1 }, (_, k) => laneY(from + k, (((from + k) % track.count) + track.count) % track.count, back)));
        const tones = new Map();
        for (let v = 0; v < position.count; v++) {
            if (position.getY(v) < lowest - 10) {
                const paint = [color.getX(v), color.getY(v), color.getZ(v)];
                tones.set(paint.map((c) => c.toFixed(4)).join(), paint);
            }
        }
        assert.equal(tones.size, 1, `${tones.size} tones under the building`);
        const [paint] = tones.values();
        const wall = onScreen(paint, light.shade.map((v, k) => v + light.sun[k] * facing));
        for (const land of [group.userData.surfaces.grass.color.toArray(), new THREE.Color(circuit.terrain.base).toArray()]) {
            const share = wall / onScreen(land, light.shade.map((v, k) => v + light.sun[k] * sun.y));
            assert.ok(share >= 0.5 && share <= 2, `the masonry is ${share.toFixed(2)} times as light as the land beside it`);
        }
    }
});

// ── The night masts (step 7 W6 N1) ───────────────────────────────────────

const night = scenes.filter((scene) => scene.circuit.atmosphere.night).flatMap((scene) => [scene, sceneOf(scene.slug, false)]);
/** Every place tvDirector.js may give a lens beside the road: a row in 45 or PLACE.shifts beside it, at each of PLACE.laterals, on both sides. */
const lensPlaces = ({ count, spacing, xs, zs, nx, nz, halfWidths }) => Array.from({ length: Math.ceil(count / 45) }, (_, k) => k * 45).flatMap((slot) => PLACE.shifts.flatMap((shift) => {
    const i = (slot + shift / spacing + count) % count;
    return PLACE.laterals.flatMap((lateral) => [-1, 1].map((side) => [xs[i] + nx[i] * side * (halfWidths[i] + lateral), zs[i] + nz[i] * side * (halfWidths[i] + lateral)]));
}));
const glowingHeads = (decor) => find(decor, (o) => o.isInstancedMesh && o.geometry.type === 'BoxGeometry' && o.material.emissiveIntensity === 3.2)[0];

check('night masts: one for each real light, 24.5 m out where the ground is free; every 60 m at Bahrain and Losail, where the new lamps only glow; none in a house, a stand, water or the pits (behind them is fine) but where the light itself stands in one, none nearer to another part of the lap, none within 8 m of any place the TV director may choose', () => {
    for (const { tag: where, slug, track, group, scenery, decor } of night) {
        const { floodlights, pitRange, grandstandBounds } = group.userData;
        const lamps = glowingHeads(decor);
        assert.equal(lamps.count, floodlights.length, `${where}: a lamp drawn for every entry`);
        const lit = floodlights.filter((lamp) => !lamp.glowOnly);
        const every = Math.round(120 / track.spacing);
        assert.ok(lit.every((lamp) => lamp.index % every === 0 && lamp.light), `${where}: the real lights keep a row in ${every}`);
        const close = ['bahrain', 'losail'].includes(slug);
        assert.ok(close ? floodlights.length >= 85 : floodlights.length === lit.length, `${where}: ${floodlights.length} lamps, ${lit.length} with a light`);
        assert.ok(floodlights.every((lamp) => !lamp.glowOnly || (lamp.index % every === every / 2 && lamp.light === undefined)), `${where}: a new lamp stands half way between two lights and names none`);
        const shores = scenery.filter(([kind]) => kind === 'water').map((row) => row[9].map(([x, z]) => [x, -z]));
        const outlines = [...grandstandBounds.map((stand) => stand.ring), ...track.landmarks.buildings, ...shores];
        const built = (x, z) => outlines.some((ring) => insideRing(x, z, ring));
        const lenses = lensPlaces(track);
        const mastRows = [];
        let near = 0;
        for (const lamp of floodlights) {
            const at = `${where}: the mast at ${lamp.index * track.spacing} m`;
            if (built(lamp.x, lamp.z)) {
                assert.ok(lamp.light && built(lamp.light.x, lamp.light.z), `${at} stands in a building or in water`);
                continue;
            }
            // On the lamp's own row, but the last place, 12 m on.
            const [row, out, side] = [0, 3].map((on) => {
                const i = (lamp.index + on) % track.count;
                const lateral = (lamp.x - track.xs[i]) * track.nx[i] + (lamp.z - track.zs[i]) * track.nz[i];
                return [i, Math.abs(lateral) - track.halfWidths[i], Math.sign(lateral), on];
            }).find(([, metres, , on]) => (on ? [14] : [24.5, 27.5]).some((reach) => Math.abs(metres - reach) < 0.01)) ?? [];
            assert.ok(row !== undefined, `${at} stands on none of its places`);
            mastRows.push(row);
            near += out < 24 ? 1 : 0;
            // Lane and garages end 23.6 m beyond the road's edge there (decor.js buildPitComplex).
            const wrapped = row > track.count / 2 ? row - track.count : row;
            assert.ok(out > 24 || !(wrapped > pitRange.from && wrapped < pitRange.to && side === pitRange.sign), `${at} stands in the pits`);
            const road = Math.min(...Array.from(track.xs, (x, r) => Math.hypot(x - lamp.x, track.zs[r] - lamp.z) - track.halfWidths[r]));
            assert.ok(road >= Math.min(24, out - 0.5), `${at} stands ${road.toFixed(1)} m from another part of the lap`);
            const lens = Math.min(...lenses.map(([x, z]) => Math.hypot(x - lamp.x, z - lamp.z)));
            assert.ok(lens >= 8, `${at} stands ${lens.toFixed(1)} m from a place of the TV director`);
        }
        assert.ok(near <= 0.1 * floodlights.length, `${where}: ${near} masts nearer than 24 m`);
        // The lap's end may leave a shorter step, as it always did.
        const step = Math.min(...mastRows.sort((a, b) => a - b).slice(1).map((row, k) => row - mastRows[k])) * track.spacing;
        assert.ok(!close || step >= 60, `${where}: two masts stand ${step} m apart along the lap`);
    }
});

check('no night mast stands within 8 m of a TV lens in its picture of the road, from 170 m before the lens to 25 m past it, nor in a still camera\'s (LD-A132 §7)', () => {
    let lenses = 0;
    let near = 0;
    for (const { tag: where, track, circuit, group, lowPower } of night) {
        const { floodlights, grandstandBounds, pitRange, sampler: ground } = group.userData;
        const aspect = lowPower ? 844 / 390 : 1440 / 900;
        const director = createTvDirector(new THREE.PerspectiveCamera(62, aspect, 0.5, 2200), track, circuit, {
            grandstandBounds, pitRange, groundHeight: (x, z) => ground.heightAt(x, z), obstacles: group, near: 0.5, loop: true, lowPower,
        });
        for (const post of director.posts.filter((p) => p.type !== 'heli')) {
            lenses++;
            for (const lamp of floodlights) {
                const distance = Math.hypot(lamp.x - post.x, lamp.z - post.z);
                if (Math.hypot(distance, Math.max(0, post.y - lamp.y)) >= 8) {
                    continue;
                }
                near++;
                // [metres from the lens's row, vertical angle of view or null for the zoom that frames 18 m at the car]
                const views = [[-60, 30], ...Array.from({ length: 196 }, (_, k) => [k - 170, null])];
                for (const [metres, still] of views) {
                    const steps = post.i + metres / track.spacing;
                    const [i, f] = [Math.floor(steps), steps - Math.floor(steps)];
                    const [a, b] = [i, i + 1].map((r) => ((r % track.count) + track.count) % track.count);
                    const x = track.xs[a] + (track.xs[b] - track.xs[a]) * f - post.x;
                    const z = track.zs[a] + (track.zs[b] - track.zs[a]) * f - post.z;
                    const car = Math.hypot(x, z);
                    if (distance > car) {
                        continue;
                    }
                    const framing = (2 * Math.atan(9 / car) * 180) / Math.PI;
                    const fov = still ?? (post.type === 'low' ? Math.min(65, Math.max(45, framing)) : Math.min(50, Math.max(12, framing)));
                    const half = Math.atan(Math.tan((fov * Math.PI) / 360) * aspect);
                    const angle = Math.acos(Math.min(1, ((lamp.x - post.x) * x + (lamp.z - post.z) * z) / (distance * car)));
                    assert.ok(angle - Math.atan2(0.3, distance) > half, `${where}: the mast at ${lamp.index * track.spacing} m stands ${distance.toFixed(1)} m before the ${post.type} lens at ${post.i * track.spacing} m, ${metres} m from its row`);
                }
            }
        }
    }
    console.log(`   ${lenses} lenses on ${night.length} builds, ${near} masts within 8 m of one, none in its picture`);
    assert.ok(lenses > 200 || !fullRun, `${lenses} lenses`);
});

console.log(`${checks} decor signage checks passed.`);
