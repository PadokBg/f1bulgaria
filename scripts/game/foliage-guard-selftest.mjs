/**
 * W3a FOL (RB-FLASH): the foliage guard in vegetation.js.
 *
 *   node scripts/game/foliage-guard-selftest.mjs
 *
 * Levels are metres beyond the tree clearance, per tier, [default, band]
 * (FOLIAGE_GUARD). The floors below come from the lead's rulings (LD-A21.2,
 * .3, .6 and LD-A21's items 1–2), so a candidate may move a level outward but
 * this test fails on any level nearer the road.
 * - Data: Red Bull Ring, Spa and Suzuka hold whole-circuit entries (desktop
 *   35/60, on Spa 35 with a band past the near forest (LD-A32), phone default
 *   ≥ 60 with a band beyond it, tier R 60 inside the band); Catalunya holds
 *   its segment, 2900–3600 m, 35/60 on every tier; step 7 W6 T2's two segments
 *   follow it, pinned exactly.
 * - Default level, every construction profile: on the three circuits no near
 *   (3D) tree inside the tier's default (the desktop tiers 35 m, the phone
 *   tiers their phone default, at least 60 m); the band trees are listed last
 *   in every chunk. Shrubs are exempt (Zandvoort keeps its dune scrub).
 * - Phone default: the phone keeps the trees of the capped set beyond its
 *   default and builds none inside it, so it does not re-fill the near cap
 *   from farther out; tier R on a phone draws exactly what the phone draws.
 * - Toggle bands: „Без мигащи ефекти“ hides exactly the trees inside the
 *   tier's band (desktop 60 m, on Spa every near tree; phone at least 90 m)
 *   and stops every foliage caster; switching off restores both; the return
 *   value still counts the casters; no material changes version.
 * - Tier R (LD-A3 step 3): no near tree inside 60 m, toggle or not, and never
 *   less than its tier's default; R does not take the toggle band (phone, and
 *   Spa's desktop: R hides only the band trees inside 60 m); setRescueFoliage
 *   follows a mid-session tier change both ways.
 * - Segment scope (Catalunya): inside 2900–3600 m the segment's levels; every
 *   tree whose nearest centreline point lies outside keeps its place and is
 *   never hidden; tier R inherits the levels.
 * - Scope: every other circuit keeps its W2 forest (Monza, Interlagos: trees
 *   inside 35 m, no band; the toggle and R change no count).
 * - No program: every near chunk shares one material (one depth material on
 *   the desktop tiers), as before. Determinism: two builds are the same.
 * - Game.js wiring (LD-3 a, LD-A3): the toggle reaches the foliage with
 *   visualsV2 off too, and setQuality passes the render tier to
 *   setRescueFoliage. Fails until INT applies step7/w3a/patches/FOL-Game.js.md.
 * - Spa's desktop toggle level (LD-A32): with the toggle no near (3D) tree on
 *   any desktop profile, R + toggle included, the level Spa's phones already
 *   have; the default level and R keep their trees; Red Bull Ring and Suzuka
 *   keep the 60 m desktop band.
 * - Step 7 W6 T2: the two bands that W3 measured and left for the new trees
 *   (Spa 2160–2550 m on the desktop tiers, run on to 2850 m; Villeneuve
 *   3400–4100 m on phones): inside each span its levels on the tiers it names,
 *   outside it and on the other tiers the circuit's own.
 * - Spa's refill on phones: as many cards as the default dropped, the nearest
 *   from 95 m off the centreline on, beside every card that stood there; none
 *   on tier R.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as THREE from 'three';

import { FOLIAGE_GUARD, TREE_CLEARANCE_EXTRA, buildVegetation, foliageGuardApplies, setFlickerSafeFoliage, setRescueFoliage } from '../../resources/js/game/vegetation.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { prepareTrack } from '../../resources/js/game/track.js';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const SAFE = { csmQuality: 'low', shadows: 'off', postFx: false };
const PROFILES = {
    phone: { lowPower: true },
    phoneRescue: { lowPower: true, quality: SAFE },
    low: { quality: { csmQuality: 'low', shadows: 'low' } },
    medium: { quality: { csmQuality: 'medium', shadows: 'medium' } },
    high: { quality: { csmQuality: 'high', shadows: 'high' } },
    ultra: { quality: { csmQuality: 'ultra', shadows: 'high', ao: true } },
    rescue: { quality: SAFE },
};
const RESCUE = new Set(['phoneRescue', 'rescue']);
const GUARDED = ['red_bull_ring', 'spa', 'suzuka'];
const UNGUARDED = ['zandvoort', 'interlagos'];
/** The rulings' floors: [default, band] per tier, tier R's level, the Catalunya segment. */
const FLOOR = { desktop: [35, 60], phone: [60, 90], rescue: 60 };
/** LD-A32: on these circuits the desktop toggle draws no near (3D) forest (its band reaches past every near tree). */
const BARE_DESKTOP_TOGGLE = ['spa'];
/** vegetation.js LOD_DISTANCE: no near (3D) tree stands farther from the centreline, so a band this wide holds them all. */
const NEAR_REACH = 140;
const SEGMENT = { slug: 'catalunya', from: 2900, to: 3600, level: [35, 60] };
/** Step 7 W6 T2, pinned exactly: W3's readings hold for these spans and levels (step7/w3a/fix/report/FIX-fol-close.md §3). */
const BANDS = {
    monza: [{ from: 1230, to: 1420, phone: [35, 60] }],
    spa: [{ from: 2160, to: 2850, desktop: [60, NEAR_REACH] }],
    villeneuve: [{ from: 3400, to: 4100, phone: [60, 60] }],
};
/** The segment's levels in this candidate (LD-A21.6 lets the segment take the band-less level as its default). */
const segmentLevel = (lowPower) => FOLIAGE_GUARD.segments?.[SEGMENT.slug]?.[0]?.[lowPower ? 'phone' : 'desktop'] ?? SEGMENT.level;

const tracks = new Map();
function trackFor(slug) {
    if (!tracks.has(slug)) {
        const data = JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));
        const circuit = circuitFor(data.slug);
        tracks.set(slug, { circuit, track: prepareTrack(data, circuit) });
    }
    return tracks.get(slug);
}

function nearMeshes(vegetation) {
    return vegetation.group.children.filter((mesh) => mesh.isInstancedMesh && mesh.name.startsWith('forest-') && mesh.name !== 'forest-billboards');
}

const matrix = new THREE.Matrix4();
const position = new THREE.Vector3();

/** The nearest centreline sample, exact, through a 16 m grid (the test's own index, not vegetation.js's). */
const grids = new Map();
function nearestSample(track, x, z) {
    const cell = 16;
    if (!grids.has(track)) {
        const map = new Map();
        for (let i = 0; i < track.count; i++) {
            const key = `${Math.floor(track.xs[i] / cell)},${Math.floor(track.zs[i] / cell)}`;
            map.set(key, [...(map.get(key) ?? []), i]);
        }
        grids.set(track, map);
    }
    const map = grids.get(track);
    const cx = Math.floor(x / cell);
    const cz = Math.floor(z / cell);
    let best = Infinity;
    let at = -1;
    for (let r = 0; r < 64 && (r - 1) * cell * ((r - 1) * cell) <= best; r++) {
        for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
                if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) {
                    continue;
                }
                for (const i of map.get(`${cx + dx},${cz + dz}`) ?? []) {
                    const d = (x - track.xs[i]) ** 2 + (z - track.zs[i]) ** 2;
                    if (d < best || (d === best && i < at)) {
                        best = d;
                        at = i;
                    }
                }
            }
        }
    }
    return { dist: Math.sqrt(best), index: at };
}

/** Every near tree of a build: metres beyond the clearance, metres along the lap (nearest centreline sample), drawn. */
function nearTrees(vegetation, track) {
    const clearance = track.width / 2 + TREE_CLEARANCE_EXTRA;
    const out = [];
    for (const mesh of nearMeshes(vegetation)) {
        const full = mesh.userData.flickerGuard?.full ?? mesh.count;
        for (let n = 0; n < full; n++) {
            mesh.getMatrixAt(n, matrix);
            position.setFromMatrixPosition(matrix);
            const hit = nearestSample(track, position.x, position.z);
            out.push({ beyond: hit.dist - clearance, along: hit.index * track.spacing, drawn: n < mesh.count, banded: n >= (mesh.userData.flickerGuard?.safe ?? full), shrub: mesh.name === 'forest-shrub' });
        }
    }
    return out;
}

const build = (slug, options) => {
    const { circuit, track } = trackFor(slug);
    return buildVegetation(track, circuit, { heightAt: () => 0 }, { ...options, birds: false });
};
/** The levels this candidate uses, read through the shape the rulings define. */
const levelsOf = (slug, lowPower) => FOLIAGE_GUARD.circuits?.[slug]?.[lowPower ? 'phone' : 'desktop'];
const EPS = 1e-3;
/** Trees this close to a level (Float32 read-back) are not judged on which side of it they fall. */
const onEdge = (t, ...levels) => levels.some((level) => Math.abs(t.beyond - level) < EPS);
/** The phone's near cap (vegetation.js lowPower profile): the 35 m build fills it on the three circuits. */
const PHONE_NEAR_CAP = 1200;

check('data: whole-circuit entries on Red Bull Ring, Spa and Suzuka at or beyond the rulings\' floors; one Catalunya segment 2900–3600 m at or beyond 35/60', () => {
    assert.deepEqual(Object.keys(FOLIAGE_GUARD.circuits ?? {}).sort(), [...GUARDED].sort(), 'whole-circuit entries');
    assert.equal(FOLIAGE_GUARD.setback, FLOOR.desktop[0], 'the caps fill from beyond 35 m on the whole circuits');
    for (const slug of GUARDED) {
        const entry = FOLIAGE_GUARD.circuits[slug];
        if (BARE_DESKTOP_TOGGLE.includes(slug)) {
            assert.equal(entry.desktop[0], FLOOR.desktop[0], `${slug}: the desktop default stays at fol-8's 35 m`);
            assert.ok(entry.desktop[1] >= NEAR_REACH, `${slug}: the desktop band (${entry.desktop[1]} m) must reach past the near forest (LD-A32)`);
        } else {
            assert.deepEqual([...entry.desktop], FLOOR.desktop, `${slug}: desktop stays at fol-8's 35/60`);
        }
        assert.ok(entry.phone[0] >= FLOOR.phone[0] && entry.phone[1] >= FLOOR.phone[1] && entry.phone[1] > entry.phone[0], `${slug}: phone ${entry.phone}`);
        assert.equal(entry.rescue, FLOOR.rescue, `${slug}: tier R at 60 m`);
        for (const tier of ['desktop', 'phone']) {
            // R hides the band trees inside its own level, so that level lies inside the band (or inside the default).
            assert.ok(entry.rescue <= entry[tier][1], `${slug} ${tier}: R's level against [${entry[tier]}]`);
        }
        assert.equal(foliageGuardApplies(trackFor(slug).track), true, slug);
    }
    assert.deepEqual(Object.keys(FOLIAGE_GUARD.segments ?? {}).sort(), [SEGMENT.slug, ...Object.keys(BANDS)].sort(), 'segment entries');
    for (const [slug, spans] of Object.entries(BANDS)) {
        assert.deepEqual(JSON.parse(JSON.stringify(FOLIAGE_GUARD.segments[slug])), spans, `${slug}: the band as W3 measured it`);
        assert.equal(foliageGuardApplies(trackFor(slug).track), true, slug);
    }
    const spans = FOLIAGE_GUARD.segments[SEGMENT.slug];
    assert.equal(spans.length, 1);
    assert.deepEqual([spans[0].from, spans[0].to], [SEGMENT.from, SEGMENT.to]);
    for (const tier of ['desktop', 'phone']) {
        const [def, band] = spans[0][tier];
        assert.ok(def >= SEGMENT.level[0] && band >= SEGMENT.level[1] && band >= def, `catalunya ${tier}: [${def}, ${band}]`);
    }
    assert.equal(foliageGuardApplies(trackFor(SEGMENT.slug).track), true, 'catalunya');
    for (const slug of UNGUARDED) {
        assert.equal(foliageGuardApplies(trackFor(slug).track), false, slug);
    }
    assert.equal(foliageGuardApplies({}), false, 'a track without a slug');
});

check('default level and phone default: no near tree inside the tier\'s default on any profile of the three circuits (desktop 35 m, phone ≥ 60 m); band trees listed last; R draws no tree inside 60 m', () => {
    for (const slug of GUARDED) {
        for (const [name, options] of Object.entries(PROFILES)) {
            const lowPower = options.lowPower === true;
            const floor = lowPower ? FLOOR.phone : FLOOR.desktop;
            const [def, band] = levelsOf(slug, lowPower) ?? floor;
            const vegetation = build(slug, options);
            const trees = nearTrees(vegetation, trackFor(slug).track).filter((t) => !t.shrub);
            for (const t of trees) {
                assert.ok(t.beyond >= Math.max(def, floor[0]) - EPS, `${slug} ${name}: a near tree ${t.beyond.toFixed(2)} m beyond the clearance, inside the default`);
                assert.ok(onEdge(t, band) || t.banded === t.beyond < band, `${slug} ${name}: band trees last (${t.beyond.toFixed(2)} m)`);
                if (RESCUE.has(name)) {
                    assert.ok(!t.drawn || t.beyond >= FLOOR.rescue - EPS, `${slug} ${name}: R draws a tree ${t.beyond.toFixed(2)} m out`);
                    assert.ok(onEdge(t, FLOOR.rescue) || t.drawn === t.beyond >= FLOOR.rescue, `${slug} ${name}: R ${lowPower ? 'draws the phone default' : 'hides the band trees inside 60 m, and only those'} (${t.beyond.toFixed(2)} m)`);
                } else {
                    assert.equal(t.drawn, true, `${slug} ${name}: the default draws every tree it built`);
                }
            }
            if (!lowPower) {
                assert.ok(trees.some((t) => t.banded), `${slug} ${name}: the band holds trees`);
            }
            vegetation.dispose();
        }
    }
});

check('phone default keeps the capped set: the phone drops the 35 m build\'s trees inside its default and does not re-fill the near cap from farther out', () => {
    for (const slug of GUARDED) {
        for (const name of ['phone', 'phoneRescue']) {
            const vegetation = build(slug, PROFILES[name]);
            // W2 and fol-8 fill the phone cap here (1,200); a re-filled cap would again.
            assert.ok(vegetation.stats.near < PHONE_NEAR_CAP, `${slug} ${name}: ${vegetation.stats.near} near trees, the cap re-filled`);
            vegetation.dispose();
        }
    }
});

check('toggle bands: „Без мигащи ефекти“ hides exactly the band (desktop 60 m, on Spa every near tree; phone ≥ 90 m) and the casters; off restores both; casters counted; no recompile, one material', () => {
    for (const slug of GUARDED) {
        for (const lowPower of [false, true]) {
            const [, band] = levelsOf(slug, lowPower) ?? (lowPower ? FLOOR.phone : FLOOR.desktop);
            const floor = (lowPower ? FLOOR.phone : FLOOR.desktop)[1];
            const vegetation = build(slug, { lowPower });
            const { track } = trackFor(slug);
            const meshes = nearMeshes(vegetation);
            const versions = meshes.map((mesh) => mesh.material.version);
            const casters = [];
            vegetation.group.traverse((object) => object.userData.flickerShadowCaster === true && casters.push(object));
            if (meshes.length > 0) {
                assert.equal(new Set(meshes.map((mesh) => mesh.material)).size, 1, 'one near material');
            }
            if (!lowPower) {
                assert.equal(new Set(meshes.map((mesh) => mesh.customDepthMaterial)).size, 1, 'one depth material');
                assert.ok(casters.length > 0);
            }
            const before = nearTrees(vegetation, track).filter((t) => !t.shrub);
            const root = new THREE.Group();
            root.add(vegetation.group);
            assert.equal(setFlickerSafeFoliage(root, true), casters.length);
            const under = nearTrees(vegetation, track).filter((t) => !t.shrub);
            for (const t of under) {
                assert.ok(onEdge(t, band) || t.drawn === t.beyond >= band, `${slug} ${lowPower ? 'phone' : 'desktop'}: the toggle draws ${t.beyond.toFixed(2)} m`);
                assert.ok(!t.drawn || t.beyond >= floor - EPS, `${slug} ${lowPower ? 'phone' : 'desktop'}: a tree ${t.beyond.toFixed(2)} m out under the toggle`);
            }
            casters.forEach((mesh) => assert.equal(mesh.castShadow, false));
            assert.equal(vegetation.setFlickerSafe(false), casters.length);
            assert.deepEqual(nearTrees(vegetation, track).filter((t) => !t.shrub).map((t) => t.drawn), before.map((t) => t.drawn), 'restored');
            casters.forEach((mesh) => assert.equal(mesh.castShadow, true));
            meshes.forEach((mesh, i) => assert.equal(mesh.material.version, versions[i], 'no recompile'));
            vegetation.dispose();
        }
    }
});

check('tier R (LD-A3 step 3): no tree inside 60 m; a mid-session drop to R and back; the toggle on R hides the band; R does not take the toggle band (phone, Spa desktop); no recompile', () => {
    const slug = 'spa';
    const { track } = trackFor(slug);
    for (const [name, options] of [['rescue', PROFILES.rescue], ['high', PROFILES.high], ['phoneRescue', PROFILES.phoneRescue], ['phone', PROFILES.phone]]) {
        const lowPower = options.lowPower === true;
        const [def, band] = levelsOf(slug, lowPower) ?? (lowPower ? FLOOR.phone : FLOOR.desktop);
        const vegetation = build(slug, options);
        const meshes = nearMeshes(vegetation);
        const versions = meshes.map((mesh) => mesh.material.version);
        const drawn = () => nearTrees(vegetation, track).filter((t) => !t.shrub && t.drawn).map((t) => t.beyond);
        const onR = (list) => list.every((d) => d >= Math.max(FLOOR.rescue, def) - EPS);
        const built = RESCUE.has(name);
        setRescueFoliage(vegetation.group, true);
        const r = drawn();
        assert.ok(onR(r), `${name}: R draws a tree inside 60 m`);
        setFlickerSafeFoliage(vegetation.group, true);
        assert.ok(drawn().every((d) => d >= band - EPS), `${name}: the toggle on R hides the band`);
        setFlickerSafeFoliage(vegetation.group, false);
        assert.deepEqual(drawn(), r, `${name}: the toggle off on R goes back to R's level`);
        if (lowPower) {
            assert.ok(r.some((d) => d < band) || r.length === 0, `${name}: R keeps the trees inside the phone band (it does not take the toggle band)`);
        } else if (band > FLOOR.rescue) {
            // A desktop band beyond R's level (Spa, LD-A32): R keeps the band trees beyond 60 m.
            assert.ok(r.some((d) => d < band), `${name}: R keeps the desktop band trees beyond 60 m (it does not take the toggle band)`);
        }
        setRescueFoliage(vegetation.group, false);
        const off = drawn();
        assert.ok(off.every((d) => d >= def - EPS), `${name}: leaving R: the default`);
        if (!lowPower) {
            assert.ok(off.length > r.length, `${name}: leaving R draws the band again`);
        } else {
            assert.deepEqual(off, r, `${name}: on a phone R draws what the phone draws`);
        }
        if (built) {
            setRescueFoliage(vegetation.group, true);
        }
        meshes.forEach((mesh, i) => assert.equal(mesh.material.version, versions[i], 'no recompile'));
        vegetation.dispose();
    }
});

check(`segment scope: Catalunya ${SEGMENT.from}–${SEGMENT.to} m at ${segmentLevel(false).join('/')} (floor ${SEGMENT.level.join('/')}) on every profile; outside it the forest keeps trees inside 35 m and is never hidden; tier R inherits the levels`, () => {
    const { track } = trackFor(SEGMENT.slug);
    const inSeg = (t) => t.along >= SEGMENT.from && t.along <= SEGMENT.to;
    const edge = (t) => Math.abs(t.along - SEGMENT.from) < 2 * track.spacing || Math.abs(t.along - SEGMENT.to) < 2 * track.spacing;
    for (const [name, options] of Object.entries(PROFILES)) {
        const [def, band] = segmentLevel(options.lowPower === true);
        const vegetation = build(SEGMENT.slug, options);
        const trees = nearTrees(vegetation, track).filter((t) => !t.shrub && !edge(t));
        const inside = trees.filter(inSeg);
        const outside = trees.filter((t) => !inSeg(t));
        assert.ok(inside.length > 0, `${name}: the segment still holds near trees`);
        for (const t of inside) {
            assert.ok(t.beyond >= Math.max(def, SEGMENT.level[0]) - EPS, `${name}: a segment tree ${t.beyond.toFixed(2)} m out`);
            assert.ok(onEdge(t, band) || t.banded === t.beyond < band, `${name}: segment band trees last`);
            assert.equal(t.drawn, true, `${name}: ${RESCUE.has(name) ? 'R inherits the default' : 'the default draws them'}`);
        }
        assert.ok(outside.some((t) => t.beyond < SEGMENT.level[0]), `${name}: outside the segment trees inside 35 m stay`);
        assert.ok(outside.every((t) => !t.banded), `${name}: no tree outside the segment is in a band`);
        setFlickerSafeFoliage(vegetation.group, true);
        const under = nearTrees(vegetation, track).filter((t) => !t.shrub && !edge(t));
        assert.ok(under.every((t) => onEdge(t, band) || t.drawn === !(inSeg(t) && t.beyond < band)), `${name}: the toggle hides the segment band only`);
        assert.ok(under.every((t) => !inSeg(t) || !t.drawn || t.beyond >= SEGMENT.level[1] - EPS), `${name}: a segment tree inside 60 m under the toggle`);
        setFlickerSafeFoliage(vegetation.group, false);
        assert.equal(setRescueFoliage(vegetation.group, !RESCUE.has(name)), 0, `${name}: R changes nothing here`);
        vegetation.dispose();
    }
});

check(`off the guard the W2 forest stays (${UNGUARDED.join(', ')}: trees inside 35 m, no band; the toggle and R change no count)`, () => {
    for (const slug of UNGUARDED) {
        const { track } = trackFor(slug);
        for (const [name, options] of Object.entries(PROFILES)) {
            const vegetation = build(slug, options);
            const meshes = nearMeshes(vegetation);
            meshes.forEach((mesh) => assert.equal(mesh.userData.flickerGuard, undefined, `${slug} ${name} ${mesh.name}: no guard band`));
            assert.ok(nearTrees(vegetation, track).some((t) => t.beyond < FLOOR.desktop[0]), `${slug} ${name}: near trees inside 35 m are kept`);
            const counts = meshes.map((mesh) => mesh.count);
            setFlickerSafeFoliage(vegetation.group, true);
            assert.equal(setRescueFoliage(vegetation.group, true), 0, `${slug} ${name}: R changes nothing`);
            meshes.forEach((mesh, i) => assert.equal(mesh.count, counts[i], `${slug} ${name}: no count change`));
            vegetation.dispose();
        }
    }
});

check('shrubs are exempt: the scrub by the road stays on every profile (Zandvoort)', () => {
    const { track } = trackFor('zandvoort');
    for (const [name, options] of Object.entries(PROFILES)) {
        const vegetation = build('zandvoort', options);
        for (const mesh of nearMeshes(vegetation)) {
            assert.equal(mesh.name, 'forest-shrub', `${name}: a shrub circuit builds shrubs only`);
            assert.equal(mesh.userData.flickerGuard, undefined, `${name}: no shrub is hidden by the toggle`);
        }
        assert.ok(nearTrees(vegetation, track).some((t) => t.beyond < FLOOR.desktop[0]), `${name}: shrubs inside 35 m are kept`);
        vegetation.dispose();
    }
});

check('determinism: two builds place the same trees (Spa desktop and phone)', () => {
    for (const lowPower of [false, true]) {
        const a = build('spa', { lowPower });
        const b = build('spa', { lowPower });
        const ma = nearMeshes(a);
        const mb = nearMeshes(b);
        assert.equal(ma.length, mb.length);
        ma.forEach((mesh, i) => {
            assert.equal(mesh.count, mb[i].count);
            assert.deepEqual(mesh.userData.flickerGuard, mb[i].userData.flickerGuard);
            assert.deepEqual(Array.from(mesh.instanceMatrix.array), Array.from(mb[i].instanceMatrix.array));
        });
        a.dispose();
        b.dispose();
    }
});

check('Game.js wiring (step7/w3a/patches/FOL-Game.js.md): the foliage follows the toggle with visualsV2 off too, and setQuality passes tier R', () => {
    const game = readFileSync('resources/js/game/Game.js', 'utf8');
    const apply = game.slice(game.indexOf('#applyFlickerSafe() {'));
    const body = apply.slice(0, apply.indexOf('\n    }\n'));
    const call = body.indexOf('setFlickerSafeFoliage(this.trackGroup');
    const gate = body.indexOf('if (flickerSafe === this.flickerSafe)');
    assert.ok(call > 0, 'setFlickerSafeFoliage is called from #applyFlickerSafe');
    assert.ok(gate < 0 || call < gate, 'before the visualsV2-gated early return');
    assert.ok(/\(this\.flickerSafeSetting \?\? this\.reducedMotion === true\) === true;\s*if \(this\.trackGroup && \w+ !== this\.\w+\) \{/.test(body), 'the page setting alone decides, not visualsV2');

    assert.ok(/import \{[^}]*\bsetRescueFoliage\b[^}]*\} from '\.\/vegetation\.js';/.test(game), 'setRescueFoliage is imported');
    const quality = game.slice(game.indexOf('    setQuality(partial = {}) {'));
    const qualityBody = quality.slice(0, quality.indexOf('\n    }\n'));
    const assign = qualityBody.indexOf('this.renderTier = tier;');
    const rescue = qualityBody.indexOf("setRescueFoliage(this.trackGroup, tier.tier === 'R')");
    assert.ok(assign > 0 && rescue > assign, 'setQuality hands the new tier to setRescueFoliage after resolving it');
});

check('Spa desktop toggle level (LD-A32): „Без мигащи ефекти“ draws no near (3D) tree on any profile of Spa, R + toggle included, the level Spa phones already have; the default and R keep their trees; Red Bull Ring and Suzuka desktop keep the 60 m band', () => {
    for (const slug of BARE_DESKTOP_TOGGLE) {
        const { track } = trackFor(slug);
        const near = (vegetation) => nearTrees(vegetation, track).filter((t) => !t.shrub);
        const drawnCount = (vegetation) => near(vegetation).filter((t) => t.drawn).length;
        for (const [name, options] of Object.entries(PROFILES)) {
            const lowPower = options.lowPower === true;
            const vegetation = build(slug, options);
            const before = near(vegetation);
            assert.ok(before.some((t) => t.drawn), `${slug} ${name}: the build draws near trees`);
            if (!lowPower && !RESCUE.has(name)) {
                assert.ok(before.some((t) => t.beyond < FLOOR.desktop[1]), `${slug} ${name}: the default still draws the trees between 35 and 60 m`);
            }
            setFlickerSafeFoliage(vegetation.group, true);
            assert.equal(drawnCount(vegetation), 0, `${slug} ${name}: the toggle still draws near trees`);
            setRescueFoliage(vegetation.group, true);
            assert.equal(drawnCount(vegetation), 0, `${slug} ${name}: R + toggle still draws near trees`);
            setFlickerSafeFoliage(vegetation.group, false);
            const onR = near(vegetation).filter((t) => t.drawn);
            assert.ok(onR.length > 0 && onR.every((t) => t.beyond >= FLOOR.rescue - EPS), `${slug} ${name}: R draws ${onR.length} near trees, at R's own 60 m level`);
            setRescueFoliage(vegetation.group, RESCUE.has(name));
            assert.deepEqual(near(vegetation).map((t) => t.drawn), before.map((t) => t.drawn), `${slug} ${name}: back to the build's own state`);
            vegetation.dispose();
        }
    }
    for (const slug of GUARDED.filter((s) => !BARE_DESKTOP_TOGGLE.includes(s))) {
        const vegetation = build(slug, PROFILES.high);
        setFlickerSafeFoliage(vegetation.group, true);
        const under = nearTrees(vegetation, trackFor(slug).track).filter((t) => !t.shrub && t.drawn);
        assert.ok(under.length > 0 && under.every((t) => t.beyond >= FLOOR.desktop[1] - EPS), `${slug} high: the toggle keeps the trees beyond 60 m`);
        vegetation.dispose();
    }
});

check('step 7 W6 T2: inside each new band its levels on the tiers it names, the band last and hidden by the toggle; outside it and on the other tiers the circuit keeps its own', () => {
    for (const [slug, [span]] of Object.entries(BANDS)) {
        const { track } = trackFor(slug);
        const whole = FOLIAGE_GUARD.circuits[slug];
        const inSpan = (t) => t.along >= span.from && t.along <= span.to;
        const edge = (t) => Math.abs(t.along - span.from) < 2 * track.spacing || Math.abs(t.along - span.to) < 2 * track.spacing;
        for (const [name, options] of Object.entries(PROFILES)) {
            const tier = options.lowPower === true ? 'phone' : 'desktop';
            const levels = (t) => (inSpan(t) ? span[tier] : undefined) ?? whole?.[tier] ?? [-Infinity, -Infinity];
            const vegetation = build(slug, options);
            const trees = nearTrees(vegetation, track).filter((t) => !t.shrub && !edge(t));
            for (const t of trees) {
                const [def, band] = levels(t);
                assert.ok(t.beyond >= def - EPS, `${slug} ${name}: a tree ${t.beyond.toFixed(2)} m out at ${t.along} m, inside ${def} m`);
                assert.ok(onEdge(t, band) || t.banded === t.beyond < band, `${slug} ${name}: the band's trees last (${t.beyond.toFixed(2)} m at ${t.along} m)`);
            }
            // It is a band and no rule for the whole lap or every tier: elsewhere trees stand nearer than 60 m.
            if (span[tier] || !whole) {
                assert.ok(trees.some((t) => inSpan(t) !== Boolean(span[tier]) && t.beyond < 60), `${slug} ${name}: no tree nearer than 60 m ${span[tier] ? 'outside' : 'inside'} the band`);
            }
            setFlickerSafeFoliage(vegetation.group, true);
            for (const t of nearTrees(vegetation, track).filter((t) => !t.shrub && !edge(t))) {
                const [, band] = levels(t);
                assert.ok(onEdge(t, band) || t.drawn === t.beyond >= band, `${slug} ${name}: the toggle draws ${t.beyond.toFixed(2)} m at ${t.along} m`);
            }
            vegetation.dispose();
        }
    }
});

check('Spa\'s refill on phones: as many cards as the default dropped, the nearest from 95 m off the centreline on, every card of tier R\'s build among them; no other circuit and no other tier refills', () => {
    const cardsOf = (vegetation) => {
        const mesh = vegetation.group.children.find((child) => child.name === 'forest-billboards');
        return Array.from({ length: mesh.count }, (_, n) => {
            mesh.getMatrixAt(n, matrix);
            return { line: matrix.elements.map((v) => v.toFixed(3)).join(' '), x: matrix.elements[12], z: matrix.elements[14] };
        });
    };
    for (const slug of GUARDED) {
        const { track } = trackFor(slug);
        const [phone, rescue] = ['phone', 'phoneRescue'].map((name) => {
            const vegetation = build(slug, PROFILES[name]);
            const result = { near: vegetation.stats.near, cards: cardsOf(vegetation) };
            vegetation.dispose();
            return result;
        });
        const before = new Set(rescue.cards.map((card) => card.line));
        const more = phone.cards.filter((card) => !before.has(card.line));
        assert.equal(phone.cards.length - more.length, rescue.cards.length, `${slug}: cards that stood there are gone`);
        if (FOLIAGE_GUARD.circuits[slug].refill !== true) {
            assert.equal(more.length, 0, `${slug}: ${more.length} more cards on the phone than on its tier R`);
            continue;
        }
        assert.equal(slug, 'spa');
        // Up to the few that a stand or a house takes out again (forest-selftest).
        assert.ok(phone.near + phone.cards.length > 3150 && phone.near + phone.cards.length <= 3200, `${slug}: ${phone.near} near trees and ${phone.cards.length} cards for a cap of 3,200`);
        const distances = more.map((card) => nearestSample(track, card.x, card.z).dist);
        assert.ok(Math.min(...distances) >= 95 - EPS && Math.max(...distances) < 132, `${slug}: new cards ${Math.min(...distances).toFixed(1)} to ${Math.max(...distances).toFixed(1)} m out, not the nearest from 95 m on`);
    }
});

console.log(`\nFoliage guard: ${checks} checks passed.`);
