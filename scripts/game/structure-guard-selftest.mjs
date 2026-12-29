/**
 * The RB-FLASH structures guard (decor.js STRUCTURE_GUARD, CROSSOVER_DECK,
 * setFlickerSafeStructures, setRescueStructures; trackside.js's deck rows;
 * trackDressing.js's neon level; Game.js's wiring; step 7 W3a STR), checked
 * on the real builds:
 *
 *   - the street pieces go only to STRUCTURE_GUARD.streetGuardCircuits;
 *     every other street circuit builds W2's walls: a 12 cm square post on
 *     every row and one fence batch on the painted-post texture all fences
 *     share, with nothing for either switch;
 *   - on a guarded circuit the catch-fence posts are 6 cm round tubes on
 *     every second row of both walls, on the old posts' material (no new
 *     program), and nothing marks them for the toggle; the street fences'
 *     texture paints no post, nor does the pit wall's fence, which takes their
 *     near level and their switch to tier R (step 7 W6 D1); elsewhere the
 *     pit-wall and corner fences keep post and mesh;
 *   - the guarded street fences' near level follows
 *     STRUCTURE_GUARD.streetFenceNear quad by quad ('empty': only the rail on
 *     the base mip level; 'faint': the strands at streetFenceFaintAlpha;
 *     'mesh': the strands whole), the full mesh from level 1 on, both walls
 *     covered exactly once, one program for every fence;
 *   - tier R (LD-A3 step 3): a build on R draws the guarded street fences'
 *     rail only, on every mip level; setRescueStructures switches a build to
 *     it and back and touches nothing else; the posts, the rail and the wall
 *     stay;
 *   - Suzuka's crossover deck sits right under the upper road and its
 *     underside clears the chase camera's highest ride over the lower road
 *     (camera.js CHASE_TUNING) with room to spare, slab and fascias in one
 *     flat tone, the overhead footprint on the built bounds; trackside.js
 *     leaves the upper road's wall rows over the deck to its parapets;
 *   - „Без мигащи ефекти“ (setFlickerSafeStructures): the Strip neon drops to
 *     its safe level and back, and a dressing attached after the toggle
 *     starts in it; the street walls and their posts stay as built (hidden
 *     posts unmasked the kerb and the toggle read higher than the default,
 *     LD-A16), and so do their fences except STRUCTURE_GUARD.streetFenceUnderToggle's;
 *   - FIX-STR-MCF (INT-a S4, LD-A53 item 2), Monaco 950-1150 m only: (i) a
 *     phone build draws tier R's rail-only chain there, (ii) every other build
 *     'sparse' (the base level rail only, every second strand from level 1
 *     on), (iii) the toggle the rail-only chain on every build, by quad and
 *     batch (streetFenceBuildLevel, streetFenceKey);
 *   - FIX-HRD-MCF (hoardings.js NEAR_BAND_BOARDS): Monaco's six left-wall
 *     boards over 1,090-1,120 m show the plain panel, in culling objects of
 *     their own, hidden on tier R (a build on R and a drop to R alike); no
 *     other board anywhere changes but the widening's four and W6's two (below);
 *   - FIX-HRD-MCF widened by name to L4's row (hoardings.js
 *     PLAIN_PANEL_BOARDS; INT-a S4, LD-A62): Monaco's four left-barrier
 *     boards over 1,800-1,824 m (the „ПРОГНОЗИ" hoarding) show the plain
 *     panel on every build, in the runs they share with their neighbours,
 *     drawn on every tier, tier R included; no other board anywhere changes;
 *   - under the toggle only (hoardings.js TOGGLE_PANEL_BOARDS; step 7 W6 D1,
 *     CO-13) Monaco's six left-barrier boards over 972-1,008 m, three „Падок“
 *     and three „ПРОГНОЗИ“, change places with plain twins in the same batch;
 *   - Game.js calls the toggle before #applyFlickerSafe's early return and the
 *     tier-R switch in setQuality (STR-Game.js.md), and that setQuality, run
 *     on CPU, switches a running Monaco build to R and back (both checks
 *     fail until INT applies that patch).
 *
 * The flash readings themselves are the lab's (padok-lab, W3a STR batches);
 * this pins the build facts they were measured on.
 *
 *   node scripts/game/structure-guard-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as THREE from 'three';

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

// A canvas stub that records every fillRect and counts the strokes per canvas (the fence textures); no-ops the rest.
const gradient = () => ({ addColorStop() {} });
globalThis.document = {
    createElement: () => {
        const rects = [];
        const strokes = { count: 0, styles: new Set() };
        const context = new Proxy(
            {
                measureText: (text) => ({ width: String(text).length * 10 }),
                createLinearGradient: gradient,
                createRadialGradient: gradient,
                createPattern: () => ({}),
                getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
                createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
                fillRect: (x, y, w, h) => rects.push([x, y, w, h]),
            },
            {
                get: (target, key) => (key === 'stroke' ? () => { strokes.count++; strokes.styles.add(target.strokeStyle); } : key in target ? target[key] : () => {}),
                set: (target, key, value) => {
                    target[key] = value;
                    return true;
                },
            }
        );
        return { width: 300, height: 150, style: {}, rects, strokes, getContext: () => context };
    },
};

const { CIRCUITS, circuitFor } = await import('../../resources/js/game/circuits.js');
const { NIGHT_FLOOD } = await import('../../resources/js/game/nightFlood.js');
const { CHASE_TUNING } = await import('../../resources/js/game/camera.js');
const { STRUCTURE_GUARD, buildCircuitDecor, setFlickerSafeStructures, setRescueStructures, streetFenceBuildLevel, streetFenceKey, streetFenceLevel, streetFenceRuns } = await import('../../resources/js/game/decor.js');
const { NEAR_BAND_BOARDS, PLAIN_PANEL_BOARDS, TOGGLE_PANEL_BOARDS } = await import('../../resources/js/game/hoardings.js');
const { buildTrackMeshes } = await import('../../resources/js/game/mesh.js');
const { prepareTrack } = await import('../../resources/js/game/track.js');
const { attachDressing } = await import('../../resources/js/game/trackDressing.js');
const { BARRIER, barrierKinds, buildTrackside } = await import('../../resources/js/game/trackside.js');

const sampler = { heightAt: () => -0.6 };
const trackOf = (slug) => prepareTrack(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')), circuitFor(slug));
const find = (root, test) => {
    const found = [];
    root.traverse((object) => {
        if (test(object)) {
            found.push(object);
        }
    });
    return found;
};
// Index.vue's SAFE_GRAPHICS: shadows 'off' is render tier R (renderTier.js).
const RESCUE = { adaptive: false, postFx: false, shadows: 'off', csmQuality: 'low', ao: false, particles: 0.25, dpr: 1 };
const scaleOf = (canvas) => canvas.width / 256;
const hasPost = (canvasOrTexture) => {
    const canvas = canvasOrTexture.image ?? canvasOrTexture;
    return canvas.rects.some(([x, y, w, h]) => x === 0 && y === 0 && w === 10 * scaleOf(canvas) && h === canvas.height);
};
const hasRail = (canvas) => canvas.rects.some(([x, y, w, h]) => x === 0 && y === 0 && w === canvas.width && h === 9 * scaleOf(canvas));
const alphaOf = (canvas) => [...canvas.strokes.styles].map((style) => Number(/,\s*([0-9.]+)\)$/.exec(style)?.[1]));
/** fenceCanvas's full mesh on every level: 24 diagonal positions over [-size, 2·size) at its size / 8 pitch, two strokes each. */
const FULL_STRANDS = 48;
/** What a street fence texture draws on its base level and above: 'empty', 'faint', 'mesh', 'rail', 'sparse' (FIX-STR-MCF (ii)), or 'other'. */
const levelOf = (map) => {
    const [near, ...far] = map.mipmaps ?? [];
    if (!near || near !== map.image || map.mipmaps.length !== 9 || !map.mipmaps.every((level, k) => level.width === 256 >> k && level.height === 256 >> k && hasRail(level) && !hasPost(level))) {
        return 'other';
    }
    if (far.every((level) => level.strokes.count === 0)) {
        return near.strokes.count === 0 ? 'rail' : 'other';
    }
    if (!far.every((level) => level.strokes.count > 0 && alphaOf(level).join() === '0.95')) {
        return 'other';
    }
    const strands = far.map((level) => level.strokes.count);
    if (near.strokes.count === 0) {
        if (strands.every((count) => count === FULL_STRANDS)) {
            return 'empty';
        }
        return strands.every((count) => count === FULL_STRANDS / STRUCTURE_GUARD.streetFenceSparsePitch) ? 'sparse' : 'other';
    }
    const near0 = { [STRUCTURE_GUARD.streetFenceFaintAlpha]: 'faint', 0.95: 'mesh' }[alphaOf(near).join()];
    return strands.every((count) => count === FULL_STRANDS) ? near0 ?? 'other' : 'other';
};
// The guarded street walls' posts: buildFencePoles' tubes; W2's street walls and the catch fences elsewhere keep 12 cm boxes.
const streetPostsOf = (root) => find(root, (o) => o.isInstancedMesh && o.geometry.type === 'CylinderGeometry' && o.geometry.parameters.radiusTop === STRUCTURE_GUARD.streetPoleWidth / 2);
const squarePostsOf = (root) => find(root, (o) => o.isInstancedMesh && o.geometry.type === 'BoxGeometry' && o.geometry.parameters.width === 0.12 && o.geometry.parameters.height === 4);
const fencesOf = (root) => find(root, (o) => o.isBatchedMesh && o.material?.map && o.material.alphaToCoverage === true);
const streetFencesOf = (root) => fencesOf(root).filter((o) => !hasPost(o.material.map));
/** The pit wall's fence, a plain mesh, where it takes the street fences' level (step 7 W6 D1): on a guarded circuit. */
const pitFencesOf = (root) => find(root, (o) => o.isMesh && !o.isBatchedMesh && o.material?.map && o.material.alphaToCoverage === true && !hasPost(o.material.map));
/** Every quad's lap metres of a fence batch (per triangle, the smallest aAlong of its three corners). */
const quadMetresOf = (fence) => {
    const index = fence.geometry.index.array;
    const along = fence.geometry.attributes.aAlong.array;
    const metres = [];
    for (let t = 0; t < index.length; t += 3) {
        metres.push(Math.min(along[index[t]], along[index[t + 1]], along[index[t + 2]]));
    }
    return metres;
};
/** A guarded Monaco fence batch's own level on a build: streetFenceBuildLevel over its quads (one level a batch). */
const ownLevelOf = (fence, phone, builtOnR = false) => {
    // The pit wall's fence begins before the line, at metres under 0: it has the level of the line on every quad.
    const levels = new Set(quadMetresOf(fence).map((m) => Math.max(0, m)).map((m) => (builtOnR && ['faint', 'rail'].includes(streetFenceKey(STRUCTURE_GUARD, 'monaco', m, phone))
        ? 'empty'
        : streetFenceBuildLevel(STRUCTURE_GUARD, 'monaco', m, phone))));
    return levels.size === 1 ? [...levels][0] : `mixed:${[...levels].join(',')}`;
};
/** A fence batch whose quads all lie in STRUCTURE_GUARD.streetFenceUnderToggle's segments of its circuit (FIX-STR-MCF (iii)). */
const underToggle = (fence, slug) => {
    const segments = STRUCTURE_GUARD.streetFenceUnderToggle[slug] ?? [];
    return quadMetresOf(fence).every((m) => segments.some((s) => m >= s.from && m < s.to));
};
/** The hoardings batch of a decor group (decor.js adds hoardings.mesh, named 'hoardings'). */
const hoardingsOf = (root) => find(root, (o) => o.isBatchedMesh && o.name === 'hoardings')[0] ?? null;
/** FIX-HRD-MCF's near-band runs (hoardings.js NEAR_BAND_BOARDS): the batch's instance ids, or none. */
const nearBandOf = (root) => hoardingsOf(root)?.userData.boards.near ?? [];
/** The geometries of the instances a batch draws as it stands (every board has one instance of its own). */
const drawnGeometries = (mesh) => mesh._instanceInfo.map((_, id) => id).filter((id) => mesh.getVisibleAt(id)).map((id) => mesh.getGeometryIdAt(id));
/** The plain twins of the toggle's boards (hoardings.js TOGGLE_PANEL_BOARDS): their geometries, or none. */
const twinsOf = (mesh) => (mesh.userData.boards.twin ?? []).map((id) => mesh.getGeometryIdAt(id));
/**
 * Every track board of some of a hoardings batch's geometries, all but the toggle's plain twins by default: its side, lap
 * metres, front atlas cell and geometry (hoardings.js boardsGeometry: 8 vertices a board).
 */
const boardsOf = (mesh, geometries = [...Array(mesh._geometryCount).keys()].filter((id) => !twinsOf(mesh).includes(id))) => {
    const { uv, aAlong, aLateral } = mesh.geometry.attributes;
    const index = mesh.geometry.index.array;
    const out = [];
    for (const id of geometries) {
        const range = mesh.getGeometryRangeAt(id);
        for (let t = range.indexStart; t < range.indexStart + range.indexCount; t += 12) {
            const base = Math.min(...index.subarray(t, t + 12));
            if (aLateral.array[base] === 0) {
                continue; // a footbridge band
            }
            const us = [0, 1, 2, 3].map((k) => uv.array[(base + k) * 2]);
            const vs = [0, 1, 2, 3].map((k) => uv.array[(base + k) * 2 + 1]);
            const cell = (Math.min(...vs) > 0.5 ? 0 : 8) + Math.floor(Math.min(...us) * 8 + 1e-6);
            out.push({ side: Math.sign(aLateral.array[base]), metres: Math.min(aAlong.array[base], aAlong.array[base + 1]), cell, geometry: id });
        }
    }
    return out;
};
/** The widening's span, pinned (FIX-HRD-MCF widened by name to L4's row): a Monaco board on the left barrier whose 6 m overlaps 1,800-1,824 m. */
const inL4Span = (slug, b) => slug === 'monaco' && b.side === -1 && b.metres < 1824 && b.metres + 6 > 1800;
const isStriped = (slug, b) => slug === 'monaco' && b.side === -1 && b.metres < 2712 && b.metres + 6 > 2700;
const isWhiteRun = (slug, b) => slug === 'monaco' && b.side === 1 && b.metres < 2232 && b.metres + 6 > 2214;
const trianglesOf = (mesh) => mesh.geometry.index.array.length / 3;
// Everything a switch could touch, per object: visibility, texture, emissive level, and the program-relevant settings.
const stateOf = (root) => find(root, () => true).map((o) => [o.visible, ...[].concat(o.material ?? []).map((m) => `${m.map?.uuid ?? '-'}:${m.emissiveIntensity ?? ''}`)].join()).join('|');
const programOf = (m) => [m.type, Boolean(m.map), m.alphaTest > 0, m.alphaToCoverage, m.side, m.transparent, m.vertexColors, m.customProgramCacheKey?.() ?? '', JSON.stringify(m.defines ?? {})].join(':');
const programsOf = (root) => find(root, (o) => o.material).map((o) => [].concat(o.material).map(programOf).join(',')).join('|');
/** The posts' material as W2 built it (and the tubes keep it): one program for both. */
const assertPostMaterial = (mesh, tag, night = false) => {
    const m = mesh.material;
    assert.equal(m.type, 'MeshStandardMaterial');
    // Under a night circuit's floodlight (nightFlood.js `post`) lighter: galvanised, not a black bar before the lit land.
    assert.equal(m.color.getHex(), new THREE.Color(0x3a3e46).multiplyScalar(night ? NIGHT_FLOOD.post : 1).getHex());
    assert.equal(m.metalness, 0.4);
    assert.equal(m.roughness, 0.6);
    assert.ok(!m.map && !m.transparent && m.alphaTest === 0, `${tag}: opaque, untextured`);
    assert.equal(mesh.castShadow, false);
    assert.equal(mesh.userData.flickerSafeHide, undefined, `${tag}: nothing marks the posts for the toggle (LD-A16)`);
};
/** Instance k of a street-post mesh stands on row (k % perSide) · every of one wall, beside the road; the other wall's rows start at `first`. */
const assertPostRows = (mesh, track, every, perSide, tag, first = 0) => {
    const p = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    for (const k of [0, 1, 2, perSide - 1, perSide, perSide + 1, mesh.count - 1]) {
        mesh.getMatrixAt(k, matrix);
        p.setFromMatrixPosition(matrix);
        const row = (k % perSide) * every + (k < perSide ? 0 : first);
        const lateral = (p.x - track.xs[row]) * track.nx[row] + (p.z - track.zs[row]) * track.nz[row];
        const along = (p.x - track.xs[row]) * track.tx[row] + (p.z - track.zs[row]) * track.tz[row];
        assert.ok(Math.abs(along) < 0.05, `${tag}: post ${k} on row ${row} (along ${along.toFixed(3)})`);
        assert.ok(Math.abs(lateral) > track.halfWidths[row], `${tag}: post ${k} beside the road (lateral ${lateral.toFixed(2)})`);
    }
};

const STREET = Object.keys(CIRCUITS).filter((slug) => CIRCUITS[slug].streetWalls === true).sort();
/**
 * The rows [first, end) of the wall on the pit side: all of them, but at Monaco, where the wall and its fence run
 * from one end of the pit wall round the lap to the other (step 7 W6 F4, W7N; the first row is even: the posts keep theirs).
 */
const pitSideRows = ({ slug, track }) => (slug === 'monaco' ? [track.pitLane.wallTo - (track.pitLane.wallTo % 2), track.count + track.pitLane.wallFrom] : [0, track.count]);
/**
 * The street circuits the lab measured the pieces on and STR-2 selected (STRUCTURE_GUARD.streetGuardCircuits as landed):
 * pinned here, so every build below is checked against the selection, not against the module's own table.
 */
const GUARDED = ['monaco', 'baku'];
check(`the street circuits are ${STREET.join(', ')}`, () => {
    assert.deepEqual(STREET, ['baku', 'jeddah', 'marina_bay', 'monaco', 'vegas']);
});

check(`the guard numbers: the street pieces on ${GUARDED.join(', ')} only, 6 cm round street posts every second row, no painted post, the near-level table and the faint alpha as landed; FIX-STR-MCF's segments at Monaco 950-1150 m, a phone's rail at the pit mouths too; darker pit posts at Silverstone on Low alone`, () => {
    assert.deepEqual(JSON.parse(JSON.stringify(STRUCTURE_GUARD)), {
        streetGuardCircuits: GUARDED,
        streetPoleWidth: 0.06,
        streetPoleEvery: 2,
        streetFencePosts: false,
        pitFenceOnLow: { silverstone: 0.5 },
        streetFenceNear: { level: 'empty', circuits: { baku: 'mesh' }, segments: {} },
        streetFenceFaintAlpha: 0.3,
        streetFenceSegments: {
            phone: { monaco: [{ from: 84, to: 136, level: 'rail' }, { from: 950, to: 1150, level: 'rail' }] },
            desktop: { baku: [{ from: 1364, to: 1412, level: 'faint' }], monaco: [{ from: 950, to: 1150, level: 'sparse' }, { from: 1150, to: 2400, level: 'faint' }] },
        },
        streetFenceSparsePitch: 2,
        streetFenceUnderToggle: { monaco: [{ from: 950, to: 1150 }] },
    });
    const table = STRUCTURE_GUARD.streetFenceNear;
    assert.ok([STRUCTURE_GUARD, STRUCTURE_GUARD.streetGuardCircuits, STRUCTURE_GUARD.pitFenceOnLow, table, table.circuits, table.segments].every(Object.isFrozen), 'frozen');
    const pitFence = (slug, options) => buildCircuitDecor(trackOf(slug), circuitFor(slug), sampler, { lowPower: false, visualsV2: true, ...options }).group.userData.wallMaterials.fence.color.r;
    const [low, high] = [{ quality: { postFx: false, shadows: 'low' } }, { quality: { postFx: true, shadows: 'high' } }];
    assert.deepEqual([pitFence('silverstone', low), pitFence('silverstone', high), pitFence('silverstone', { ...low, lowPower: true }), pitFence('monza', low)], [0.5, 1, 1, 1], 'the pit fence keeps half its light on Low at Silverstone alone');
    // FIX-STR-MCF's tables: guarded circuits only, frozen, segments in lap metres that do not overlap; a device's levels
    // are the street fence's own ('rail' only on a phone, 'sparse' only off one); the 'sparse' pitch still tiles 256 px.
    const segmentsOk = (list, tag, levels) => {
        assert.ok(Object.isFrozen(list), `${tag}: frozen`);
        const sorted = [...list].sort((a, b) => a.from - b.from);
        sorted.forEach((s, k) => {
            assert.ok(Object.isFrozen(s) && s.from >= 0 && s.to > s.from && (levels === null || levels.includes(s.level)), `${tag} ${s.from}-${s.to}: ${s.level}`);
            assert.ok(k === 0 || sorted[k - 1].to <= s.from, `${tag}: segments overlap at ${s.from}`);
        });
    };
    const devices = STRUCTURE_GUARD.streetFenceSegments;
    assert.ok(Object.isFrozen(devices) && Object.keys(devices).every((d) => ['phone', 'desktop'].includes(d)), 'devices: phone and desktop');
    for (const [device, bySlug] of Object.entries(devices)) {
        assert.ok(Object.isFrozen(bySlug), `${device}: frozen`);
        for (const [slug, list] of Object.entries(bySlug)) {
            assert.ok(GUARDED.includes(slug), `${device} segments on ${slug}`);
            segmentsOk(list, `${device}/${slug}`, device === 'phone' ? ['empty', 'faint', 'rail'] : ['empty', 'faint', 'sparse']);
        }
    }
    const toggle = STRUCTURE_GUARD.streetFenceUnderToggle;
    assert.ok(Object.isFrozen(toggle), 'toggle table: frozen');
    for (const [slug, list] of Object.entries(toggle)) {
        assert.ok(GUARDED.includes(slug), `toggle segments on ${slug}`);
        segmentsOk(list, `toggle/${slug}`, null);
    }
    assert.ok(Number.isInteger(STRUCTURE_GUARD.streetFenceSparsePitch) && 256 % (32 * STRUCTURE_GUARD.streetFenceSparsePitch) === 0, 'the sparse pitch tiles the 256 px level');
    assert.ok(GUARDED.every((slug) => STREET.includes(slug)) && new Set(GUARDED).size === GUARDED.length, 'guarded circuits: street circuits, once each');
    assert.ok(STRUCTURE_GUARD.streetFenceFaintAlpha > 0.2, 'the faint strands stay over the fence material\'s alphaTest (0.2)');
    // A valid table: guarded circuits only, the near levels, segments in lap metres that do not overlap.
    for (const [slug, level] of Object.entries(table.circuits)) {
        assert.ok(GUARDED.includes(slug) && ['empty', 'faint', 'mesh'].includes(level), `circuit entry ${slug}: ${level}`);
    }
    for (const [slug, list] of Object.entries(table.segments)) {
        assert.ok(GUARDED.includes(slug), `segments on ${slug}`);
        const sorted = [...list].sort((a, b) => a.from - b.from);
        sorted.forEach((s, k) => {
            assert.ok(['empty', 'faint'].includes(s.level) && s.from >= 0 && s.to > s.from && Object.isFrozen(s), `${slug} ${s.from}-${s.to}: ${s.level}`);
            assert.ok(k === 0 || sorted[k - 1].to <= s.from, `${slug}: segments overlap at ${s.from}`);
        });
    }
});

check('the level table: a segment (from <= m < to) wins over its circuit, a circuit over the default; runs of one level, in order', () => {
    const table = { level: 'empty', circuits: { baku: 'faint' }, segments: { baku: [{ from: 500, to: 1000, level: 'empty' }], monaco: [{ from: 950, to: 1150, level: 'faint' }] } };
    assert.equal(streetFenceLevel(table, 'jeddah', 700), 'empty');
    assert.equal(streetFenceLevel(table, 'baku', 499.9), 'faint');
    assert.equal(streetFenceLevel(table, 'baku', 500), 'empty');
    assert.equal(streetFenceLevel(table, 'baku', 999.9), 'empty');
    assert.equal(streetFenceLevel(table, 'baku', 1000), 'faint');
    assert.equal(streetFenceLevel(table, 'monaco', 949), 'empty');
    assert.equal(streetFenceLevel(table, 'monaco', 1100), 'faint');
    assert.equal(streetFenceLevel(table, 'monaco', 1150), 'empty');
    const levelAt = (row) => (row >= 5 && row < 8 ? 'faint' : 'empty');
    assert.deepEqual(streetFenceRuns(levelAt, 0, 10), [{ level: 'empty', from: 0, to: 5 }, { level: 'faint', from: 5, to: 8 }, { level: 'empty', from: 8, to: 10 }]);
    assert.deepEqual(streetFenceRuns(levelAt, 6, 7), [{ level: 'faint', from: 6, to: 7 }]);
    assert.deepEqual(streetFenceRuns(() => 'empty', 120, 240), [{ level: 'empty', from: 120, to: 240 }]);
    // FIX-STR-MCF: a build's device segment wins over the near level; the toggle mark rides on the level.
    const guard = {
        streetFenceNear: table,
        streetFenceSegments: { phone: { monaco: [{ from: 950, to: 1150, level: 'rail' }] }, desktop: { monaco: [{ from: 960, to: 1000, level: 'sparse' }] } },
        streetFenceUnderToggle: { monaco: [{ from: 1000, to: 1100 }] },
    };
    assert.equal(streetFenceBuildLevel(guard, 'monaco', 949.9, true), 'empty', 'a phone, before the segment: the near level');
    assert.equal(streetFenceBuildLevel(guard, 'monaco', 950, true), 'rail', 'a phone, in its segment');
    assert.equal(streetFenceBuildLevel(guard, 'monaco', 1100, true), 'rail', 'over the near table\'s faint segment too');
    assert.equal(streetFenceBuildLevel(guard, 'monaco', 1150, true), 'empty');
    assert.equal(streetFenceBuildLevel(guard, 'monaco', 955, false), 'faint', 'a desktop: the phone segment does not reach it (the near table)');
    assert.equal(streetFenceBuildLevel(guard, 'monaco', 960, false), 'sparse');
    assert.equal(streetFenceBuildLevel(guard, 'monaco', 1100, false), 'faint', 'a desktop past its segment: the near table');
    assert.equal(streetFenceBuildLevel(guard, 'baku', 1000, true), 'faint', 'segments name their circuit only');
    assert.equal(streetFenceKey(guard, 'monaco', 999.9, false), 'sparse');
    assert.equal(streetFenceKey(guard, 'monaco', 1000, false), 'faint~toggle');
    assert.equal(streetFenceKey(guard, 'monaco', 1000, true), 'rail~toggle');
    assert.equal(streetFenceKey(guard, 'monaco', 1100, true), 'rail');
    assert.equal(streetFenceKey(guard, 'baku', 1000, false), 'faint');
    assert.equal(streetFenceKey({ ...guard, streetFenceUnderToggle: {} }, 'monaco', 1000, false), 'faint', 'no toggle table entry, no mark');
});

const builds = [];
for (const slug of STREET) {
    const track = trackOf(slug);
    for (const lowPower of slug === 'monaco' ? [false, true] : [false]) {
        const decor = buildCircuitDecor(track, circuitFor(slug), sampler, { lowPower, visualsV2: true });
        decor.group.updateMatrixWorld(true);
        builds.push({ slug, track, lowPower, guarded: GUARDED.includes(slug), decor, tag: `${slug}/${lowPower ? 'phone' : 'desktop'}` });
    }
}

check(`street posts: on ${GUARDED.join(', ')} 6 cm tubes on every second row of both walls, elsewhere W2's 12 cm square post on every row; one material for both, never marked for the toggle (${builds.length} builds)`, () => {
    for (const build of builds) {
        const { track, decor, tag, guarded } = build;
        const [first, end] = pitSideRows(build);
        const tubes = streetPostsOf(decor.group);
        const wallSquares = squarePostsOf(decor.group).filter((o) => o.count === 2 * track.count);
        if (!guarded) {
            assert.equal(tubes.length, 0, `${tag}: no tubes off the guard`);
            assert.equal(wallSquares.length, 1, `${tag}: W2's square street posts, one on every row of both walls`);
            const [mesh] = wallSquares;
            assert.deepEqual(Object.keys(mesh.geometry.attributes).filter((k) => k !== 'aAlong').sort(), ['normal', 'position', 'uv']);
            assertPostMaterial(mesh, tag, circuitFor(build.slug).atmosphere.night === true);
            assertPostRows(mesh, track, 1, track.count, tag);
            continue;
        }
        assert.equal(tubes.length, 1, `${tag}: one street-post mesh`);
        const [mesh] = tubes;
        const g = mesh.geometry;
        assert.equal(g.parameters.radiusTop, STRUCTURE_GUARD.streetPoleWidth / 2);
        assert.equal(g.parameters.radiusBottom, STRUCTURE_GUARD.streetPoleWidth / 2);
        assert.equal(g.parameters.height, 4);
        const perSide = Math.floor((track.count - 1) / STRUCTURE_GUARD.streetPoleEvery) + 1;
        assert.equal(first % STRUCTURE_GUARD.streetPoleEvery, 0, `${tag}: the pit side's posts keep the rows they had`);
        assert.equal(mesh.count, perSide + Math.floor((end - 1 - first) / STRUCTURE_GUARD.streetPoleEvery) + 1, `${tag}: ${mesh.count} posts`);
        // The program is the material's and the attribute set's: the old 12 cm box had the same material and attributes.
        assert.deepEqual(Object.keys(g.attributes).filter((k) => k !== 'aAlong').sort(), ['normal', 'position', 'uv']);
        assertPostMaterial(mesh, tag);
        // Spacing: instance k stands on row 2k (k < perSide) of one wall, then the other wall's rows again.
        assertPostRows(mesh, track, STRUCTURE_GUARD.streetPoleEvery, perSide, tag, first);
        assert.equal(wallSquares.length, 0, `${tag}: no square post on every row`);
    }
});

check('Monaco\'s pit side: at both mouths of the lane a post every second row, on the wall the simulation holds the car at, never nearer', () => {
    for (const { track, decor, tag } of builds.filter(({ slug }) => slug === 'monaco')) {
        const [mesh] = streetPostsOf(decor.group);
        const { from, to, wallFrom, wallTo, sign } = track.pitLane;
        const matrix = new THREE.Matrix4();
        const found = new Set();
        for (let n = 0; n < mesh.count; n++) {
            mesh.getMatrixAt(n, matrix);
            const [x, z] = [matrix.elements[12], matrix.elements[14]];
            for (const row of [...Array(wallFrom - from).keys()].map((k) => from + k).concat([...Array(to - wallTo).keys()].map((k) => wallTo + k))) {
                const i = (row + track.count) % track.count;
                const out = sign * ((x - track.xs[i]) * track.nx[i] + (z - track.zs[i]) * track.nz[i]);
                if (Math.abs((x - track.xs[i]) * track.tx[i] + (z - track.zs[i]) * track.tz[i]) < 0.05 && out > 0 && out < 20) {
                    const held = (sign > 0 ? track.wallRight : track.wallLeft)[i];
                    assert.ok(out > held && out < held + 0.3, `${tag}: row ${row}: a post at ${out.toFixed(2)} m, the car is held at ${held.toFixed(2)}`);
                    found.add(row);
                }
            }
        }
        assert.ok(found.size >= (wallFrom - from + to - wallTo) / 2 - 1, `${tag}: ${found.size} rows of the mouths have a post`);
    }
});

check('street fences: on a guarded circuit no painted post, the build\'s level of the table quad by quad (streetFenceBuildLevel: the near level or FIX-STR-MCF\'s device segment), one batch per key (streetFenceKey: the toggle\'s quads apart), and the pit wall\'s fence on their near level (W6 D1); elsewhere one batch on the shared painted-post texture, and the pit fence keeps post, mesh and generated mips; both walls once; one program for all fences', () => {
    for (const build of builds) {
        const { decor, tag, slug, track, guarded, lowPower } = build;
        const street = streetFencesOf(decor.group);
        const pit = decor.wallMaterials.fence;
        assert.deepEqual(pitFencesOf(decor.group).map((o) => o.material), guarded ? [pit] : [], `${tag}: one pit wall fence on a street fence's level, on a guarded circuit only`);
        if (guarded) {
            assert.equal(levelOf(pit.map), streetFenceBuildLevel(STRUCTURE_GUARD, slug, 0, lowPower), `${tag}: the pit wall's fence at the street fences' near level`);
        } else {
            assert.ok(hasPost(pit.map), `${tag}: the pit wall's fence keeps its post`);
            assert.ok(pit.map.image.strokes.count > 0 && pit.map.mipmaps.length === 0, `${tag}: the pit fence keeps its mesh and generated mips`);
        }
        if (!guarded) {
            assert.equal(street.length, 0, `${tag}: no fence without its painted post off the guard`);
            const walls = fencesOf(decor.group).filter((o) => trianglesOf(o) === 2 * 2 * track.count);
            assert.equal(walls.length, 1, `${tag}: W2's one street fence batch, both walls, every quad once`);
            const [batch] = walls;
            assert.equal(batch.material.map, pit.map, `${tag}: on the texture every fence shares (W2's)`);
            for (const key of ['type', 'alphaTest', 'alphaToCoverage', 'side', 'metalness', 'roughness', 'transparent', 'vertexColors']) {
                assert.equal(batch.material[key], pit[key], `${tag}: ${key} as the pit fence's`);
            }
            assert.equal(batch.material.customProgramCacheKey(), pit.customProgramCacheKey(), `${tag}: no patch`);
            assert.equal(batch.castShadow, false, `${tag}: the fence casts no shadow`);
            continue;
        }
        const want = new Set(Array.from({ length: track.count }, (_, row) => streetFenceKey(STRUCTURE_GUARD, slug, row * track.spacing, lowPower)));
        assert.equal(street.length, want.size, `${tag}: one street fence batch per key (${[...want].join(', ')})`);
        let triangles = 0;
        const keys = new Set();
        for (const fence of street) {
            const level = levelOf(fence.material.map);
            assert.ok(['empty', 'faint', 'mesh', 'rail', 'sparse'].includes(level), `${tag}: a fence level on a build off tier R (${level})`);
            for (const key of ['type', 'alphaTest', 'alphaToCoverage', 'side', 'metalness', 'roughness', 'transparent', 'vertexColors']) {
                assert.equal(fence.material[key], pit[key], `${tag}: ${key} as the pit fence's`);
            }
            assert.equal(fence.material.map.wrapS, pit.map.wrapS);
            assert.equal(fence.material.map.wrapT, pit.map.wrapT);
            if (slug !== 'monaco') {
                assert.equal(fence.material.customProgramCacheKey(), pit.customProgramCacheKey(), `${tag}: no patch on either (Monaco's has the tunnel's, as before)`);
            }
            assert.equal(fence.castShadow, false, `${tag}: the fence casts no shadow`);
            // Every quad of the batch (two triangles from rows q and q + 1) takes the level the build's table gives row q,
            // and every quad of one batch the same key (the toggle's quads are a batch of their own).
            const index = fence.geometry.index.array;
            const along = fence.geometry.attributes.aAlong.array;
            let key = null;
            for (let t = 0; t < index.length; t += 3) {
                const metres = Math.min(along[index[t]], along[index[t + 1]], along[index[t + 2]]);
                assert.equal(streetFenceBuildLevel(STRUCTURE_GUARD, slug, metres, lowPower), level, `${tag}: the quad at ${metres.toFixed(1)} m on the ${level} batch`);
                const quadKey = streetFenceKey(STRUCTURE_GUARD, slug, metres, lowPower);
                assert.ok(key === null || key === quadKey, `${tag}: one key per batch (${key} and ${quadKey} at ${metres.toFixed(1)} m)`);
                key = quadKey;
            }
            keys.add(key);
            triangles += index.length / 3;
        }
        assert.deepEqual([...keys].sort(), [...want].sort(), `${tag}: every key on a batch of its own`);
        const [first, end] = pitSideRows(build);
        assert.equal(triangles, 2 * (track.count + end - first), `${tag}: both walls, every quad once`);
    }
});

// ── Tier R (LD-A3 step 3) ────────────────────────────────────────────────

const monaco = builds.find((b) => b.slug === 'monaco' && !b.lowPower);
const rescueBuilds = [false, true].map((lowPower) => {
    const decor = buildCircuitDecor(monaco.track, circuitFor('monaco'), sampler, { lowPower, quality: RESCUE, visualsV2: true });
    decor.group.updateMatrixWorld(true);
    return { decor, tag: `monaco/${lowPower ? 'phone' : 'desktop'} R` };
});

check('tier R: a build on R draws the street fences\' rail only, on every mip level, and not FIX-HRD-MCF\'s near-band boards; the posts, the rail and the wall stay', () => {
    for (const { decor, tag } of rescueBuilds) {
        const street = streetFencesOf(decor.group);
        assert.ok(street.length >= 1, `${tag}: the street fence`);
        for (const fence of street) {
            assert.equal(levelOf(fence.material.map), 'rail', `${tag}: rail only on all ${fence.material.map.mipmaps.length} levels`);
            assert.equal(fence.visible, true, `${tag}: the fence (its rail) still draws`);
        }
        const mesh = hoardingsOf(decor.group);
        const nearBand = nearBandOf(decor.group);
        assert.ok(nearBand.length >= 1 && nearBand.every((id) => mesh.getVisibleAt(id) === false), `${tag}: the near-band boards are not drawn on R`);
        const [posts] = streetPostsOf(decor.group);
        assert.ok(posts && posts.visible, `${tag}: the posts stay`);
        const walls = find(decor.group, (o) => o.isBatchedMesh && !o.material.map && o.visible);
        assert.ok(walls.length >= 1, `${tag}: the concrete wall stays`);
        assert.equal(levelOf(decor.wallMaterials.fence.map), 'rail', `${tag}: the pit wall's fence shows its rail only too (W6 D1)`);
    }
});

check('tier R mid-session: setRescueStructures puts a build on the rail-only texture and back, and hides FIX-HRD-MCF\'s near-band boards and back; nothing else changes, no program changes', () => {
    for (const { decor, tag, lowPower } of [...builds.filter((b) => b.slug === 'monaco'), ...rescueBuilds]) {
        const root = decor.group;
        const built = rescueBuilds.some((b) => b.decor === decor);
        const fences = [...streetFencesOf(root), ...pitFencesOf(root)];
        assert.equal(pitFencesOf(root).length, 1, `${tag}: the pit wall's fence`);
        const near = fences.map((f) => f.material.map);
        const programs = programsOf(root);
        const isFence = find(root, () => true).map((o) => fences.includes(o));
        const others = () => stateOf(root).split('|').filter((s, k) => !isFence[k]).join('|');
        const rest = others();
        const mesh = hoardingsOf(root);
        const nearBand = nearBandOf(root);
        assert.ok(nearBand.length >= 1, `${tag}: Monaco's near-band boards`);
        // A fence whose own level is the rail (FIX-STR-MCF (i) on a phone) has nothing to switch either way.
        const ownRail = fences.filter((f) => quadMetresOf(f).every((m) => streetFenceBuildLevel(STRUCTURE_GUARD, 'monaco', m, (lowPower ?? tag.includes('phone')) === true) === 'rail')).length;
        // To R (a drop mid-session, or the build's own tier again).
        assert.equal(setRescueStructures(root, true), built ? 0 : fences.length - ownRail + nearBand.length, `${tag}: switched to R`);
        assert.ok(fences.every((f) => levelOf(f.material.map) === 'rail'), `${tag}: rail only on R`);
        assert.ok(nearBand.every((id) => mesh.getVisibleAt(id) === false), `${tag}: the near-band boards hidden on R`);
        assert.equal(setRescueStructures(root, true), 0, `${tag}: again, nothing to switch`);
        assert.equal(programsOf(root), programs, `${tag}: no program changes on R`);
        assert.equal(others(), rest, `${tag}: nothing else changes`);
        // Leaving R: each fence's own level, and the boards. A build made on R has no batch for 'faint': its quads are in 'empty'.
        assert.equal(setRescueStructures(root, false), fences.length - ownRail + nearBand.length, `${tag}: back off R`);
        assert.ok(fences.every((f) => levelOf(f.material.map) === ownLevelOf(f, (lowPower ?? tag.includes('phone')) === true, built)), `${tag}: each fence's own level off R`);
        assert.ok(nearBand.every((id) => mesh.getVisibleAt(id) === true), `${tag}: the near-band boards drawn off R`);
        if (!built) {
            assert.deepEqual(fences.map((f) => f.material.map), near, `${tag}: the build's own textures again`);
        }
        assert.equal(programsOf(root), programs, `${tag}: no program changes off R`);
        assert.equal(others(), rest, `${tag}: nothing else changed`);
        setRescueStructures(root, built);
    }
});

// ── Suzuka's crossover ───────────────────────────────────────────────────

const suzuka = trackOf('suzuka');
const suzukaDecor = buildCircuitDecor(suzuka, circuitFor('suzuka'), sampler, { lowPower: false, visualsV2: true });
suzukaDecor.group.updateMatrixWorld(true);

check('Suzuka\'s crossover: a thin deck right under the upper road, its underside over the chase camera\'s highest ride, one flat tone', () => {
    assert.equal(suzukaDecor.crossings.length, 1, 'one grade separation');
    const [crossing] = suzukaDecor.crossings;
    const bridges = find(suzukaDecor.group, (o) => o.isMesh && o.userData.overheadOccluder === true && o.userData.overheadFootprint?.halfAlong === 13);
    assert.equal(bridges.length, 1);
    const [bridge] = bridges;
    const box = new THREE.Box3().setFromObject(bridge);
    const up = crossing.index;
    const low = crossing.lower;
    // The chase camera's highest ride over the road under it (speed raises it), the lower road's highest point under the deck.
    const ride = CHASE_TUNING.height + CHASE_TUNING.heightSpeed;
    let road = -Infinity;
    for (let r = low - 5; r <= low + 5; r++) {
        road = Math.max(road, suzuka.ys[(r + suzuka.count) % suzuka.count]);
    }
    const clearance = box.min.y - (road + ride);
    assert.ok(clearance >= 0.15, `the deck's underside ${clearance.toFixed(2)} m over the camera's ride (gap ${(suzuka.ys[up] - suzuka.ys[low]).toFixed(2)} m)`);
    assert.ok(Math.abs(box.min.y - (suzuka.ys[up] - 0.12)) < 1e-3, `underside ${(suzuka.ys[up] - box.min.y).toFixed(3)} m under the upper road`);
    const footprint = bridge.userData.overheadFootprint;
    assert.ok(Math.abs(footprint.bottom - box.min.y) < 1e-3 && Math.abs(footprint.top - box.max.y) < 1e-3, 'the footprint on the built bounds');
    const colours = new Set();
    const c = bridge.geometry.attributes.color.array;
    for (let i = 0; i < c.length; i += 3) {
        colours.add(`${c[i].toFixed(4)},${c[i + 1].toFixed(4)},${c[i + 2].toFixed(4)}`);
    }
    assert.equal(colours.size, 2, 'deck and fascias');
    const lum = [...colours].map((s) => s.split(',').map(Number)).map(([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b);
    assert.ok(Math.max(...lum) / Math.min(...lum) < 1.3, `deck and fascias within one tone (${lum.map((l) => l.toFixed(3)).join(' / ')})`);
});

check('Suzuka\'s crossover deck runs wall to wall over the upper road and covers the lower road\'s corridor; the parapets stand on the upper walls', () => {
    const [{ index: up, lower: low, deck }] = suzukaDecor.crossings;
    assert.ok(deck, 'the deck rectangle is published for trackside.js');
    const wallUp = Math.max(suzuka.wallLeft[up], suzuka.wallRight[up]);
    assert.ok(Math.abs(deck.halfAcross - (wallUp + 0.3)) < 1e-9, `half width ${deck.halfAcross} = the upper wall ${wallUp} + the parapet`);
    assert.equal(deck.road, suzuka.ys[up]);
    // Every point of the lower road's corridor (wall to wall, every metre) that lies inside the upper corridor lies on the deck.
    const inDeck = (x, z) => {
        const dx = x - deck.x;
        const dz = z - deck.z;
        return Math.abs(dx * deck.dirX + dz * deck.dirZ) <= deck.halfAlong && Math.abs(dx * deck.dirZ - dz * deck.dirX) <= deck.halfAcross;
    };
    let inside = 0;
    for (let r = low - 12; r <= low + 12; r++) {
        const i = (r + suzuka.count) % suzuka.count;
        for (let o = -suzuka.wallLeft[i]; o <= suzuka.wallRight[i]; o += 1) {
            const x = suzuka.xs[i] + suzuka.nx[i] * o;
            const z = suzuka.zs[i] + suzuka.nz[i] * o;
            const lateral = (x - suzuka.xs[up]) * suzuka.nx[up] + (z - suzuka.zs[up]) * suzuka.nz[up];
            const along = (x - suzuka.xs[up]) * suzuka.tx[up] + (z - suzuka.zs[up]) * suzuka.tz[up];
            if (Math.abs(lateral) <= wallUp && Math.abs(along) <= 30) {
                assert.ok(inDeck(x, z), `lower row ${i} offset ${o}: under the upper road but off the deck`);
                inside++;
            }
        }
    }
    assert.ok(inside > 100, `${inside} lower-corridor points checked`);
});

check('trackside: no armco on the upper road over the deck (its parapets are the barrier), the lower road keeps its armco under it', () => {
    const circuit = circuitFor('suzuka');
    const materials = { concrete: suzukaDecor.wallMaterials.concrete, steel: suzukaDecor.wallMaterials.steel };
    const plain = buildTrackside(suzuka, circuit, { materials, sampler }).userData.trackside;
    const decked = buildTrackside(suzuka, circuit, { materials, sampler, decks: suzukaDecor.crossings.map((c) => c.deck) }).userData.trackside;
    const [{ deck }] = suzukaDecor.crossings;
    const kinds = barrierKinds(suzuka, circuit);
    let upper = 0;
    let lower = 0;
    for (const side of [-1, 1]) {
        const wall = side > 0 ? suzuka.wallRight : suzuka.wallLeft;
        const table = side > 0 ? kinds.right : kinds.left;
        for (let i = 0; i < suzuka.count; i++) {
            const dx = suzuka.xs[i] + suzuka.nx[i] * side * wall[i] - deck.x;
            const dz = suzuka.zs[i] + suzuka.nz[i] * side * wall[i] - deck.z;
            if (Math.abs(dx * deck.dirX + dz * deck.dirZ) <= deck.halfAlong && Math.abs(dx * deck.dirZ - dz * deck.dirX) <= deck.halfAcross && table[i] === BARRIER.armco) {
                if (Math.abs(suzuka.ys[i] - deck.road) <= 1.5) {
                    upper++;
                } else {
                    lower++;
                }
            }
        }
    }
    assert.ok(upper >= 20 && lower >= 10, `${upper} upper and ${lower} lower armco rows in the deck's plan`);
    assert.equal(plain.armcoRows - decked.armcoRows, upper, `armco rows ${plain.armcoRows} → ${decked.armcoRows}: exactly the upper road's under the parapets`);
});

const w2Rescue = STREET.filter((slug) => !GUARDED.includes(slug)).map((slug) => {
    const decor = buildCircuitDecor(trackOf(slug), circuitFor(slug), sampler, { lowPower: true, quality: RESCUE, visualsV2: true });
    decor.group.updateMatrixWorld(true);
    return { decor, tag: `${slug}/phone R` };
});

check(`a circuit without the street pieces carries none of them, on any tier: Suzuka and W2's street walls (${w2Rescue.map((b) => b.tag.split('/')[0]).join(', ')}) keep square posts and the shared painted-post fence, and neither switch has anything to switch`, () => {
    const roots = [
        { root: suzukaDecor.group, tag: 'suzuka/desktop' },
        ...builds.filter((b) => !b.guarded).map((b) => ({ root: b.decor.group, tag: b.tag })),
        ...w2Rescue.map((b) => ({ root: b.decor.group, tag: b.tag })),
    ];
    for (const { root, tag } of roots) {
        assert.equal(streetPostsOf(root).length, 0, `${tag}: no street tubes`);
        assert.equal(streetFencesOf(root).length, 0, `${tag}: every fence keeps its painted post`);
        assert.ok(squarePostsOf(root).length >= 1, `${tag}: square posts`);
        const before = stateOf(root);
        const programs = programsOf(root);
        assert.equal(setRescueStructures(root, true), 0, `${tag}: tier R: nothing`);
        assert.equal(setFlickerSafeStructures(root, true), 0, `${tag}: the toggle: nothing`);
        assert.equal(stateOf(root), before, tag);
        assert.equal(setRescueStructures(root, false), 0, `${tag}: leaving R: nothing`);
        setFlickerSafeStructures(root, false);
        assert.equal(stateOf(root), before, tag);
        assert.equal(programsOf(root), programs, tag);
    }
});

// ── „Без мигащи ефекти“ ──────────────────────────────────────────────────

/** What the toggle switches in Monaco's hoardings (W6 D1): one run of boards off, its plain twin on. */
const TOGGLED_RUNS = 2;

check('the toggle and the guarded street walls: the posts and the walls stay as built, and so do the fences but FIX-STR-MCF (iii)\'s, which take the rail-only texture (a rail fence already is), and W6 D1\'s boards; no program changes; back as built', () => {
    // The toggle's table names Monaco alone: on every other guarded circuit it finds nothing to switch.
    for (const { decor, tag } of builds.filter((b) => b.guarded && b.slug !== 'monaco')) {
        const before = stateOf(decor.group);
        assert.equal(setFlickerSafeStructures(decor.group, true), 0, `${tag}: the toggle: nothing`);
        assert.equal(stateOf(decor.group), before, `${tag}: as built under the toggle`);
        setFlickerSafeStructures(decor.group, false);
    }
    for (const { decor, tag } of [...builds.filter((b) => b.slug === 'monaco'), ...rescueBuilds]) {
        const root = decor.group;
        const fences = [...streetFencesOf(root), ...pitFencesOf(root)];
        const built = fences.map((f) => f.material.map);
        const toggled = fences.filter((f) => underToggle(f, 'monaco'));
        assert.equal(toggled.length, 1, `${tag}: one fence batch under the toggle (Monaco 950-1150 m)`);
        const switching = toggled.filter((f) => levelOf(f.material.map) !== 'rail').length;
        const isFence = find(root, () => true).map((o) => fences.includes(o));
        const others = () => stateOf(root).split('|').filter((s, k) => !isFence[k]).join('|');
        const rest = others();
        const programs = programsOf(root);
        const [posts] = streetPostsOf(root);
        assert.equal(setFlickerSafeStructures(root, true), switching + TOGGLED_RUNS, `${tag}: the toggle's fences and boards switched, and nothing else`);
        assert.equal(root.userData.structuresFlickerSafe, true);
        assert.ok(toggled.every((f) => levelOf(f.material.map) === 'rail'), `${tag}: rail only there under the toggle`);
        assert.deepEqual(fences.map((f, k) => (toggled.includes(f) ? null : f.material.map)), built.map((map, k) => (toggled.includes(fences[k]) ? null : map)), `${tag}: every other fence at its level`);
        assert.equal(posts.visible, true, `${tag}: the posts stay`);
        assert.equal(others(), rest, `${tag}: every other object as before`);
        assert.equal(programsOf(root), programs, `${tag}: no program changes`);
        assert.equal(setFlickerSafeStructures(root, false), switching + TOGGLED_RUNS);
        assert.equal(root.userData.structuresFlickerSafe, false);
        assert.deepEqual(fences.map((f) => f.material.map), built, `${tag}: back as built`);
        assert.equal(others(), rest, `${tag}: back as built`);
    }
});

check('FIX-HRD-MCF: Monaco\'s six left-wall boards over 1,090-1,120 m show the plain panel on every build, in culling objects of their own, drawn off tier R and hidden on it; no other board anywhere changes but the widening\'s four (the next check); \'hoardings\' keeps its name and decor.js adds it', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(NEAR_BAND_BOARDS)), { monaco: [{ side: -1, from: 1090, to: 1120 }] });
    assert.ok(Object.isFrozen(NEAR_BAND_BOARDS) && Object.values(NEAR_BAND_BOARDS).every((list) => Object.isFrozen(list) && list.every(Object.isFrozen)), 'frozen');
    const all = [...builds, ...rescueBuilds.map((b) => ({ ...b, slug: 'monaco' })), { decor: suzukaDecor, tag: 'suzuka/desktop', slug: 'suzuka' }];
    for (const { decor, tag, slug } of all) {
        const mesh = hoardingsOf(decor.group);
        assert.ok(mesh && decor.group.children.includes(mesh), `${tag}: decor.js adds hoardings.mesh, named 'hoardings'`);
        const boards = boardsOf(mesh);
        if (slug !== 'monaco') {
            assert.equal(mesh.userData.boards.near, undefined, `${tag}: no near-band board`);
            assert.ok(boards.every((b) => b.cell !== 15), `${tag}: no board shows the plain panel`);
            continue;
        }
        const near = boards.filter((b) => b.side === -1 && b.metres < 1120 && b.metres + 6 > 1090);
        assert.deepEqual(near.map((b) => b.metres), [1086, 1092, 1098, 1104, 1110, 1116], `${tag}: the six boards`);
        assert.ok(near.every((b) => b.cell === 15), `${tag}: the plain panel on all six`);
        assert.ok(boards.every((b) => near.includes(b) || inL4Span(slug, b) || isStriped(slug, b) || isWhiteRun(slug, b) || b.cell !== 15), `${tag}: no other board plain but the widening's four, the two at 2,700 m and the three at 2,214 m`);
        const ids = mesh.userData.boards.near;
        const nearGeometries = [...new Set(near.map((b) => b.geometry))];
        assert.deepEqual(ids.map((id) => mesh.getGeometryIdAt(id)).sort(), nearGeometries.sort(), `${tag}: the near-band runs' instances`);
        assert.ok(boards.every((b) => near.includes(b) === nearGeometries.includes(b.geometry)), `${tag}: those runs hold the six boards and no other`);
        const rescue = tag.endsWith(' R');
        const { twin: plain } = mesh.userData.boards;
        for (let id = 0; id < mesh._instanceInfo.length; id++) {
            assert.equal(mesh.getVisibleAt(id), !(rescue && ids.includes(id)) && !plain.includes(id), `${tag}: instance ${id} ${ids.includes(id) ? 'near-band' : plain.includes(id) ? 'a plain twin' : 'other'}`);
        }
    }
});

check('FIX-HRD-MCF widened to L4\'s row (PLAIN_PANEL_BOARDS): Monaco\'s four left-barrier boards over 1,800-1,824 m (the „ПРОГНОЗИ" hoarding) show the plain panel on every build, in the runs they share with boards that keep their panels (not near-band), drawn on every tier, tier R included, through a switch of tier and back; so do the two striped ones at 2,700 m and the three on the right at 2,214 m; fifteen plain boards at Monaco, none elsewhere', () => {
    assert.ok(PLAIN_PANEL_BOARDS, 'hoardings.js exports PLAIN_PANEL_BOARDS');
    assert.deepEqual(JSON.parse(JSON.stringify(PLAIN_PANEL_BOARDS)), { monaco: [{ side: -1, from: 1800, to: 1824 }, { side: -1, from: 2700, to: 2712 }, { side: 1, from: 2214, to: 2232 }] });
    assert.ok(Object.isFrozen(PLAIN_PANEL_BOARDS) && Object.values(PLAIN_PANEL_BOARDS).every((list) => Object.isFrozen(list) && list.every(Object.isFrozen)), 'frozen');
    const all = [...builds, ...rescueBuilds.map((b) => ({ ...b, slug: 'monaco' })), { decor: suzukaDecor, tag: 'suzuka/desktop', slug: 'suzuka' }];
    for (const { decor, tag, slug } of all) {
        const mesh = hoardingsOf(decor.group);
        const boards = boardsOf(mesh);
        if (slug !== 'monaco') {
            assert.ok(boards.every((b) => b.cell !== 15), `${tag}: no plain board`);
            continue;
        }
        const l4 = boards.filter((b) => inL4Span(slug, b));
        assert.deepEqual(l4.map((b) => b.metres), [1800, 1806, 1812, 1818], `${tag}: the four boards`);
        assert.ok(l4.every((b) => b.cell === 15), `${tag}: the plain panel on all four`);
        assert.equal(boards.filter((b) => b.cell === 15).length, 15, `${tag}: fifteen plain boards: FIX-HRD-MCF's six, these four, the two at 2,700 m and the three at 2,214 m`);
        assert.deepEqual(boards.filter((b) => isStriped(slug, b)).map((b) => [b.metres, b.cell]), [[2700, 15], [2706, 15]], `${tag}: the two at 2,700 m`);
        assert.deepEqual(boards.filter((b) => isWhiteRun(slug, b)).map((b) => [b.metres, b.cell]), [[2214, 15], [2220, 15], [2226, 15]], `${tag}: the three at 2,214 m`);
        const nearGeometries = mesh.userData.boards.near.map((id) => mesh.getGeometryIdAt(id));
        const l4Geometries = [...new Set(l4.map((b) => b.geometry))];
        assert.ok(l4Geometries.every((g) => !nearGeometries.includes(g)), `${tag}: not in a near-band run (no R hiding)`);
        assert.ok(l4Geometries.every((g) => boards.some((b) => b.geometry === g && b.cell !== 15)), `${tag}: in runs they share with boards that keep their panels`);
        const instances = [...Array(mesh._instanceInfo.length).keys()].filter((id) => l4Geometries.includes(mesh.getGeometryIdAt(id)));
        const drawn = (when) => assert.ok(instances.length >= 1 && instances.every((id) => mesh.getVisibleAt(id) === true), `${tag}: drawn ${when}`);
        const rescue = tag.endsWith(' R');
        drawn('as built');
        setRescueStructures(decor.group, !rescue);
        drawn(rescue ? 'after leaving R' : 'after a drop to R');
        setRescueStructures(decor.group, rescue);
        drawn('after the switch back');
    }
});

check('W6 D1 (CO-13): Monaco\'s six left-barrier boards over 972-1,008 m, three „Падок“ and three „ПРОГНОЗИ“, show the plain panel under the toggle only, through hidden twins on the same corners in the same batch: fifteen plain boards as built, twenty-one under the toggle, the same number drawn, tier R\'s hiding untouched; no other circuit has any', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(TOGGLE_PANEL_BOARDS)), { monaco: [{ side: -1, from: 972, to: 1008 }] });
    assert.ok(Object.isFrozen(TOGGLE_PANEL_BOARDS) && Object.values(TOGGLE_PANEL_BOARDS).every((list) => Object.isFrozen(list) && list.every(Object.isFrozen)), 'frozen');
    const place = (mesh, { geometry, metres }) => {
        const { position, aAlong } = mesh.geometry.attributes;
        const { vertexStart, vertexCount } = mesh.getGeometryRangeAt(geometry);
        const corners = [];
        for (let v = vertexStart; v < vertexStart + vertexCount; v++) {
            if (aAlong.getX(v) === metres || aAlong.getX(v) === metres + 6) {
                corners.push([position.getX(v), position.getY(v), position.getZ(v)]);
            }
        }
        return corners;
    };
    const all = [...builds, ...rescueBuilds.map((b) => ({ ...b, slug: 'monaco' })), { decor: suzukaDecor, tag: 'suzuka/desktop', slug: 'suzuka' }];
    for (const { decor, tag, slug } of all) {
        const mesh = hoardingsOf(decor.group);
        if (slug !== 'monaco') {
            assert.deepEqual(mesh.userData.boards, {}, `${tag}: no board for the toggle`);
            continue;
        }
        const { toggle: boards, twin } = mesh.userData.boards;
        assert.equal(boards.length + twin.length, TOGGLED_RUNS, `${tag}: runs of their own`);
        const own = boardsOf(mesh, boards.map((id) => mesh.getGeometryIdAt(id)));
        const twins = boardsOf(mesh, twinsOf(mesh));
        assert.deepEqual(own.map((b) => [b.side, b.metres]), [972, 978, 984, 990, 996, 1002].map((m) => [-1, m]), `${tag}: the six boards`);
        // Cell 9 is the dark blue „Падок“ board, cell 2 the white „ПРОГНОЗИ“ one (hoardings.js panelSpecs).
        assert.deepEqual(own.map((b) => b.cell), [9, 9, 9, 2, 2, 2], `${tag}: „Падок“ gives way to „ПРОГНОЗИ“ there`);
        assert.ok(twins.every((b) => b.cell === 15), `${tag}: the twins are plain`);
        assert.deepEqual(twins.map((b) => place(mesh, b)), own.map((b) => place(mesh, b)), `${tag}: on the same corners`);
        const drawn = () => boardsOf(mesh, drawnGeometries(mesh));
        const hidden = tag.endsWith(' R') ? 6 : 0;
        const before = drawn();
        assert.equal(before.filter((b) => b.cell === 15).length, 15 - hidden, `${tag}: fifteen plain boards as built (tier R hides six)`);
        setFlickerSafeStructures(decor.group, true);
        const under = drawn();
        assert.equal(under.filter((b) => b.cell === 15).length, 21 - hidden, `${tag}: twenty-one under the toggle`);
        assert.deepEqual(under.map((b) => b.metres * b.side).sort(), before.map((b) => b.metres * b.side).sort(), `${tag}: the same places are drawn`);
        setFlickerSafeStructures(decor.group, false);
        assert.deepEqual(drawn(), before, `${tag}: back as built`);
    }
});

check('the Strip neon: its safe level under the toggle and back; a dressing attached after the toggle starts dimmed', () => {
    const vegas = trackOf('vegas');
    const circuit = circuitFor('vegas');
    assert.equal(circuit.landmark?.type, 'neon');
    const group = buildTrackMeshes(vegas, circuit, { lowPower: true, visualsV2: true });
    const piece = attachDressing(group, vegas, circuit, true);
    const [mesh] = piece.children;
    const [lit, safe] = mesh.userData.flickerSafeIntensity;
    assert.equal(lit, mesh.material.emissiveIntensity);
    assert.ok(safe > 0 && safe <= lit * 0.3, `safe ${safe} against ${lit}`);
    assert.equal(setFlickerSafeStructures(group, true), 1, 'the neon, and nothing else');
    assert.equal(mesh.material.emissiveIntensity, safe);
    setFlickerSafeStructures(group, false);
    assert.equal(mesh.material.emissiveIntensity, lit);
    const later = buildTrackMeshes(vegas, circuit, { lowPower: true, visualsV2: true });
    setFlickerSafeStructures(later, true);
    const dimmed = attachDressing(later, vegas, circuit, true).children[0];
    assert.equal(dimmed.material.emissiveIntensity, safe);
});

// ── Game.js (STR-Game.js.md, INT's) ──────────────────────────────────────

const GAME_URL = new URL('../../resources/js/game/Game.js', import.meta.url);
const gameText = readFileSync(GAME_URL, 'utf8').replace(/\r\n/g, '\n');

check('Game.js wiring: the toggle before #applyFlickerSafe\'s early return, the tier-R switch in setQuality with its shadow refresh (STR-Game.js.md hunks 1-3)', () => {
    const game = gameText;
    const decorImports = [...game.matchAll(/import \{([^}]*)\} from '\.\/decor\.js';/g)].map((m) => m[1]).join(',');
    assert.match(decorImports, /\bsetFlickerSafeStructures\b/, 'imports setFlickerSafeStructures from ./decor.js');
    assert.match(decorImports, /\bsetRescueStructures\b/, 'imports setRescueStructures from ./decor.js');
    const toggle = game.slice(game.indexOf('    #applyFlickerSafe() {'));
    const call = toggle.indexOf('setFlickerSafeStructures(this.trackGroup, (this.flickerSafeSetting ?? this.reducedMotion === true) === true);');
    assert.ok(call > 0 && call < toggle.indexOf('if (flickerSafe === this.flickerSafe) {'), 'the toggle call reads the page\'s setting, before the early return');
    const quality = game.slice(game.indexOf('    setQuality(partial = {}) {'));
    const body = quality.slice(0, quality.indexOf('\n    }\n'));
    assert.match(body, /this\.renderTier = tier;[\s\S]*if \(this\.trackGroup && setRescueStructures\(this\.trackGroup, tier\.tier === 'R'\) > 0\) \{\n\s*this\.cascadedShadows\?\.invalidate\(\);\n\s*\}/, 'setQuality hands the resolved tier to setRescueStructures and refreshes the shadows on a change');
});

/**
 * Game.js's own setQuality, compiled into a stand-in class so it runs on CPU: the lab never drops a running game to tier R
 * (each run starts on its preset), and Index.vue's rescue look reaches setQuality mid-session. The method's text and
 * Game.js's module-level helpers it calls (clamp, clampLowPowerQuality, clampAdaptiveQuality) are copied from Game.js;
 * every name it calls that Game.js imports comes from that same module (renderTier.js, qualityGovernor.js, decor.js, and
 * whatever another package's hunk calls); its private members are no-ops and the members it only forwards to are inert
 * stand-ins. Only the tier it resolves and the switches act, on a real build.
 *
 * @returns {Promise<{Harness?: Function, members?: string[], stubbed?: string[], error?: string}>}
 */
async function setQualityHarness() {
    const start = gameText.indexOf('\n    setQuality(partial = {}) {\n');
    if (start < 0) {
        return { error: 'Game.js has no setQuality(partial = {})', stubbed: [] };
    }
    const method = gameText.slice(start + 1, gameText.indexOf('\n    }\n', start + 1) + 7);
    const imports = new Map();
    for (const m of gameText.matchAll(/^import \{([^}]*)\} from '(\.\/[^']+)';$/gm)) {
        for (const spec of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
            imports.set(spec.split(/\s+as\s+/).pop(), { spec, from: new URL(m[2], GAME_URL).href });
        }
    }
    const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'typeof', 'void', 'await', 'new', 'super']);
    // The calls of a function's body (from its first brace on), comments left out.
    const freeCalls = (text) => {
        const body = text.slice(text.indexOf('{')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
        return [...new Set([...body.matchAll(/(?<![\w$.#])([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]))].filter((n) => !KEYWORDS.has(n) && !(n in globalThis));
    };
    const localOf = (name) => {
        const at = gameText.indexOf(`\nfunction ${name}(`);
        return at < 0 ? null : gameText.slice(at + 1, gameText.indexOf('\n}\n', at) + 3);
    };
    const lines = [];
    const locals = new Map();
    const stubbed = [];
    const pending = freeCalls(method);
    while (pending.length) {
        const name = pending.shift();
        if (imports.has(name) || locals.has(name) || stubbed.includes(name)) {
            continue;
        }
        const local = localOf(name);
        if (local) {
            locals.set(name, local);
            pending.push(...freeCalls(local));
        } else {
            stubbed.push(name);
        }
    }
    const used = [...imports].filter(([name]) => freeCalls(method).includes(name) || [...locals.values()].some((t) => freeCalls(t).includes(name)));
    for (const [, { spec, from }] of used) {
        lines.push(`import { ${spec} } from ${JSON.stringify(from)};`);
    }
    lines.push(...locals.values());
    lines.push(...stubbed.map((name) => `const ${name} = () => 0;`));
    const privates = [...new Set([...method.matchAll(/this\.#([\w$]+)/g)].map((m) => m[1]))];
    const members = privates.map((name) => (new RegExp(`this\\.#${name}\\(`).test(method)
        ? `    #${name}() { this.calls.push(${JSON.stringify(name)}); return ${new RegExp(`this\\.#${name}\\([^;]*?\\)\\.(?:catch|then)\\(`).test(method) ? 'Promise.resolve()' : 'false'}; }`
        : `    #${name};`));
    lines.push('export class Harness {', '    calls = [];', ...members, '    constructor(fields) {', '        Object.assign(this, fields);', '    }', method, '}');
    const source = lines.join('\n');
    // Every public member the method reads or forwards to (this.quality, this.particles, this.trackGroup, …).
    const memberNames = [...new Set([...method.matchAll(/this\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))];
    try {
        const { Harness } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
        return { Harness, members: memberNames, stubbed };
    } catch (error) {
        return { error: `the stand-in did not compile: ${error.message}`, stubbed };
    }
}

const harness = await setQualityHarness();

check('Game.js setQuality, run on CPU: a drop to tier R mid-session (Index.vue\'s rescue look) puts Monaco\'s street fences on the rail-only texture and refreshes the shadows once; a change inside R or inside a tier switches nothing; leaving R brings each fence\'s own level back; W2\'s street walls never switch', () => {
    assert.ok(harness.Harness, harness.error);
    assert.deepEqual(harness.stubbed, [], `every call in setQuality resolves to Game.js's own code (stubbed: ${harness.stubbed?.join(', ')})`);
    const HIGH = { adaptive: false, postFx: true, shadows: 'high', csmQuality: 'high', ao: false, particles: 1, dpr: 2 };
    const PHONE = { adaptive: false, postFx: false, shadows: 'low', csmQuality: 'low', ao: false, particles: 0.5, dpr: 1.5 };
    // Every member setQuality reads or forwards to: inert stand-ins, so only the tier and the switches act.
    const inert = new Proxy(function inert() {}, { get: (target, key) => (key === 'then' ? undefined : inert), apply: () => false });
    // A session started on R has no cascaded-shadow controller (Game builds none for shadows 'off', and leaving R
    // mid-session does not build one), so nothing is refreshed there; elsewhere a recording stand-in counts the refreshes.
    const run = (root, lowPower, startQuality) => {
        const shadows = { invalidations: 0, setQuality: () => ({ relinked: true }), invalidate() { this.invalidations++; } };
        const fields = Object.fromEntries(harness.members.map((name) => [name, inert]));
        Object.assign(fields, {
            disposed: false,
            lowPower,
            quality: { ...startQuality },
            autoQualityStage: 0,
            autoQualitySlowSeconds: 0,
            baseDpr: startQuality.dpr,
            renderTier: null,
            cascadedShadows: startQuality.shadows === 'off' ? null : shadows,
            trackGroup: root,
            resize() {},
        });
        const game = new harness.Harness(fields);
        // As the constructor leaves it: the quality clamped and the tier resolved.
        game.setQuality({});
        return { game, shadows };
    };
    const street = (root) => streetFencesOf(root);
    for (const { decor, tag, lowPower } of builds.filter((b) => b.slug === 'monaco')) {
        const root = decor.group;
        const start = lowPower ? PHONE : HIGH;
        const { game, shadows } = run(root, lowPower, start);
        const fences = street(root);
        const near = fences.map((f) => f.material.map);
        const programs = programsOf(root);
        assert.ok(fences.length >= 1 && fences.every((f) => ['empty', 'faint', 'rail', 'sparse'].includes(levelOf(f.material.map))), `${tag}: built at each fence's own level`);
        assert.equal(game.renderTier.tier, lowPower ? 'P' : 'H', `${tag}: the start tier`);
        game.setQuality(RESCUE);
        assert.equal(game.renderTier.tier, 'R', `${tag}: the rescue look is tier R`);
        assert.ok(fences.every((f) => levelOf(f.material.map) === 'rail'), `${tag}: rail only after the drop to R`);
        assert.equal(shadows.invalidations, 1, `${tag}: one shadow refresh for the switch`);
        game.setQuality({ particles: 0.5 });
        assert.equal(game.renderTier.tier, 'R');
        assert.equal(shadows.invalidations, 1, `${tag}: a change inside R switches nothing`);
        game.setQuality(start);
        assert.equal(game.renderTier.tier, lowPower ? 'P' : 'H', `${tag}: back off R`);
        assert.deepEqual(fences.map((f) => f.material.map), near, `${tag}: the near level's own textures again`);
        assert.equal(shadows.invalidations, 2, `${tag}: one refresh for the way back`);
        game.setQuality({ particles: lowPower ? 0.25 : 0.75 });
        assert.equal(shadows.invalidations, 2, `${tag}: a change inside the tier switches nothing`);
        assert.equal(programsOf(root), programs, `${tag}: no program changed on the way`);
    }
    for (const { decor, tag } of rescueBuilds) {
        const root = decor.group;
        const phone = tag.includes('phone');
        const { game } = run(root, phone, RESCUE);
        const fences = street(root);
        assert.equal(game.renderTier.tier, 'R', `${tag}: started on R`);
        assert.ok(fences.length >= 1 && fences.every((f) => levelOf(f.material.map) === 'rail'), `${tag}: a build on R starts rail only`);
        game.setQuality(phone ? PHONE : HIGH);
        assert.equal(game.renderTier.tier, phone ? 'P' : 'H', `${tag}: left R`);
        assert.ok(fences.every((f) => levelOf(f.material.map) === ownLevelOf(f, phone, true)), `${tag}: leaving R draws each fence's own level`);
        game.setQuality(RESCUE);
        assert.ok(fences.every((f) => levelOf(f.material.map) === 'rail'), `${tag}: back on R, rail only again`);
    }
    for (const { decor, tag } of builds.filter((b) => !b.guarded)) {
        const root = decor.group;
        const before = stateOf(root);
        const { game, shadows } = run(root, false, HIGH);
        game.setQuality(RESCUE);
        game.setQuality(HIGH);
        assert.equal(shadows.invalidations, 0, `${tag}: W2's walls: nothing to switch, no refresh`);
        assert.equal(stateOf(root), before, tag);
    }
});

console.log(`structure-guard-selftest: ${checks} checks OK`);
