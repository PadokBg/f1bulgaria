/**
 * Kerb profile contracts (mesh.js kerbs, near-track spec L1/K/S2):
 *
 *   - the ridge period is ONE number for the eye, the sim, the sound and the
 *     camera (0.9 m): what the body feels is what the eye sees;
 *   - the kerb lip covers exactly the 2 cm of asphalt the 12 cm edge line
 *     leaves outside it, so the lip no longer hides the paint;
 *   - the built geometry stays within the height bounds, its crests repeat
 *     every period, and the paint's v runs one red + white pair per cycle —
 *     the cycle surfaceShader's Nyquist fade assumes;
 *   - the K1 ripple is gone at the kerb's outer edge, so its outline runs
 *     smooth (step 7 W6, F6), while the ridges stay between.
 *
 *   node scripts/game/kerb-profile-selftest.mjs [public/game-tracks/spa.json]
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as THREE from 'three';

import { circuitFor } from '../../resources/js/game/circuits.js';
import { KERB_PAINT_V3, KERB_PROFILE, KERB_V3, kerbCreases, kerbRangeGeometry, kerbWave } from '../../resources/js/game/mesh.js';
import { SURFACE_LOOK_SLUGS, surfaceLookFor } from '../../resources/js/game/surfaceLooks.js';
import { EDGE_LINE, kerbNyquistFade } from '../../resources/js/game/surfaceShader.js';
import { findKerbRanges, prepareTrack } from '../../resources/js/game/track.js';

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

check('one ridge period for the geometry, the sim, the sound and the camera', () => {
    for (const file of ['sim.js', 'sound.js', 'camera.js']) {
        const source = readFileSync(`resources/js/game/${file}`, 'utf8');
        const match = /const KERB_PERIOD = ([\d.]+);/.exec(source);
        assert.ok(match, `${file} declares KERB_PERIOD`);
        assert.equal(Number(match[1]), KERB_PROFILE.period, file);
    }
});

check('the kerb lip covers exactly the asphalt strip outside the edge line', () => {
    assert.equal(KERB_PROFILE.lip, EDGE_LINE.from);
    assert.ok(EDGE_LINE.to - EDGE_LINE.from >= 0.1, 'line at least 10 cm (ISC App. O)');
});

const file = process.argv[2] ?? 'public/game-tracks/spa.json';
const data = JSON.parse(readFileSync(file, 'utf8'));
const track = prepareTrack(data, circuitFor(data.slug));
const ranges = findKerbRanges(track).filter((range) => range.to - range.from >= 4);

check(`built kerbs (${data.slug}, ${ranges.length} ranges): height bounds, crest period, paint cycle`, () => {
    assert.ok(ranges.length > 3, 'kerbs to test');
    for (const range of ranges.slice(0, 12)) {
        const geometry = kerbRangeGeometry(track, range);
        const position = geometry.getAttribute('position');
        const uv = geometry.getAttribute('uv');
        const along = geometry.getAttribute('aAlong');
        const lateral = geometry.getAttribute('aLateral');
        const half = geometry.getAttribute('aHalfWidth');
        const STATIONS = 6;
        const rows = position.count / STATIONS;
        const crests = [];
        for (let k = 0; k < rows; k++) {
            const top = k * STATIONS + 3; // outer crest vertex
            const lip = k * STATIONS; // lip at the asphalt
            // Height over the track surface there: the row profile and bank
            // interpolated exactly as mesh.js lerpRow does.
            const rowF = along.getX(top) / track.spacing;
            const base = Math.floor(rowF);
            const t = rowF - base;
            const i0 = ((base % track.count) + track.count) % track.count;
            const i1 = (i0 + 1) % track.count;
            const y = track.ys[i0] + (track.ys[i1] - track.ys[i0]) * t;
            const bank = track.bankSlope[i0] + (track.bankSlope[i1] - track.bankSlope[i0]) * t;
            const rise = position.getY(top) - y + lateral.getX(top) * bank;
            // Float32 world positions: ~0.1 mm of slack.
            assert.ok(rise >= 0.02 - 5e-4, `crest ${rise.toFixed(4)} m: above the inner ridge`);
            assert.ok(rise <= KERB_PROFILE.height + 5e-4, `crest ${rise.toFixed(4)} m over the road`);
            // The lip starts 2 cm inside the asphalt edge.
            const inside = half.getX(lip) - Math.abs(lateral.getX(lip));
            assert.ok(Math.abs(inside - KERB_PROFILE.lip) < 1e-4, `lip ${inside.toFixed(4)} m inside the edge`);
            crests.push([along.getX(top), uv.getY(top), rise]);
        }
        // Serration: sampled at crest and trough, so crests (local maxima of
        // the relative height) are one period apart along the kerb.
        const s0 = crests[0][0];
        for (const [s, v] of crests) {
            // v runs one red + white pair per 2·block metres from the kerb start.
            assert.ok(Math.abs(v - (s - s0) / (2 * KERB_PROFILE.block)) < 2e-3, `v at ${s.toFixed(2)} m`);
        }
        const step = crests[1][0] - crests[0][0];
        assert.ok(Math.abs(step - KERB_PROFILE.period / 2) < 1e-3, `sub-rows every half period (${step})`);
        // Peaks and troughs alternate each sub-row: the ridge repeats every period.
        for (let k = 0; k + 2 < crests.length - 1; k++) {
            const peak = k % 2 === 0;
            assert.ok(peak ? crests[k][2] > crests[k + 1][2] : crests[k][2] < crests[k + 1][2], `ridge phase at ${crests[k][0].toFixed(2)} m`);
            assert.ok(Math.abs(crests[k][2] - crests[k + 2][2]) < 5e-4, `period ${KERB_PROFILE.period} m`);
        }
        geometry.dispose();
    }
});

// ── K1–K3 (near-track phase 3, FEATURE_GAME_VISUALS_V2) ──

check('K1: one block per ridge period, every paint joint on a crease', () => {
    assert.equal(KERB_V3.block, KERB_PROFILE.period, 'block = period: joints fall on the ridges');
    for (const profile of ['ripple', 'sawtooth', 'ramp']) {
        const creases = kerbCreases(profile);
        assert.equal(creases[0], 0, `${profile}: a crease at every joint (s = k·0.9)`);
        for (const c of creases) {
            assert.ok(c >= 0 && c < KERB_PROFILE.period);
        }
    }
    // The wave: crest (+1) on the joints, trough (−1) inside the block.
    assert.equal(kerbWave('ripple', 0), 1);
    assert.equal(kerbWave('ripple', 0.9 * 7), 1);
    assert.ok(Math.abs(kerbWave('ripple', 0.45) + 1) < 1e-9);
    assert.equal(kerbWave('sawtooth', 1.8), 1);
    assert.ok(Math.abs(kerbWave('sawtooth', 0.2) + 1) < 1e-9, 'sawtooth drops over 0.2 m');
    assert.ok(Math.abs(kerbWave('sawtooth', 0.55)) < 1e-9, 'and rises over 0.7 m');
    assert.equal(kerbWave('ramp', 0.3), 0);
});

check('K1: every circuit look names a known profile', () => {
    for (const slug of [...SURFACE_LOOK_SLUGS, 'unknown']) {
        assert.ok(['ripple', 'sawtooth', 'ramp'].includes(surfaceLookFor(slug).kerb.profile), slug);
    }
});

/** Height over the track surface at a vertex: the row profile and bank interpolated as mesh.js lerpRow does. */
function riseAt(position, along, lateral, v) {
    const rowF = along.getX(v) / track.spacing;
    const base = Math.floor(rowF);
    const t = rowF - base;
    const i0 = ((base % track.count) + track.count) % track.count;
    const i1 = (i0 + 1) % track.count;
    const y = track.ys[i0] + (track.ys[i1] - track.ys[i0]) * t;
    const bank = track.bankSlope[i0] + (track.bankSlope[i1] - track.bankSlope[i0]) * t;
    return position.getY(v) - y + lateral.getX(v) * bank;
}

check('F6: the outer edge of a K1 kerb runs level, 5 cm up (ramp: 4), and the ridges stay inside it', () => {
    const n = KERB_V3.stations.length;
    for (const [profile, edge] of [['ripple', 0.05], ['sawtooth', 0.05], ['ramp', 0.04]]) {
        for (const range of ranges.slice(0, 6)) {
            const geometry = kerbRangeGeometry(track, range, profile);
            const [position, along, lateral] = ['position', 'aAlong', 'aLateral'].map((name) => geometry.getAttribute(name));
            let [low, high] = [Infinity, -Infinity];
            for (let first = 0; first < position.count; first += 2 * (n + 1)) {
                for (let r = 0; r < 2; r++) {
                    const outer = first + r * (n - 1) + n - 2;
                    assert.ok(Math.abs(riseAt(position, along, lateral, outer) - edge) < 1e-3, `${profile}: the edge ${riseAt(position, along, lateral, outer).toFixed(4)} m up`);
                    // 0.75 m out: the last ridged station.
                    low = Math.min(low, riseAt(position, along, lateral, outer - 1));
                    high = Math.max(high, riseAt(position, along, lateral, outer - 1));
                }
            }
            assert.ok(profile === 'ramp' ? high - low < 1e-3 : high - low > 0.015, `${profile}: ridges of ${((high - low) * 1000).toFixed(1)} mm`);
            geometry.dispose();
        }
    }
});

for (const profile of ['ripple', 'sawtooth', 'ramp']) {
    check(`K1 ${profile} kerbs (${data.slug}): height bounds, ≤ 4 cm in the first 0.5 m, period, joints on crest rows; a smooth sheet per segment (top and wall), crisp crests (no shared crease vertex)`, () => {
        const n = KERB_V3.stations.length;
        const perSegment = 2 * (n + 1);
        for (const range of ranges.slice(0, 10)) {
            const geometry = kerbRangeGeometry(track, range, profile);
            const position = geometry.getAttribute('position');
            const normal = geometry.getAttribute('normal');
            const uv = geometry.getAttribute('uv');
            const along = geometry.getAttribute('aAlong');
            const lateral = geometry.getAttribute('aLateral');
            const half = geometry.getAttribute('aHalfWidth');
            assert.equal(position.count % perSegment, 0, 'two strips of two rows per segment');
            const segments = position.count / perSegment;
            assert.equal(geometry.index.count, segments * (n - 1) * 6, 'one quad per station gap and segment');
            const s0 = along.getX(0);
            let crestHeight = null;
            // Vertex v of segment k: top strip rows r = 0, 1 at first + r·(n − 1) + station; the wall after it.
            const top = (k, r, st) => k * perSegment + r * (n - 1) + st;
            const wall = (k, r, st) => k * perSegment + 2 * (n - 1) + r * 2 + st;
            for (let k = 0; k < segments; k++) {
                for (let r = 0; r < 2; r++) {
                    for (let st = 0; st < n - 1; st++) {
                        const v = top(k, r, st);
                        const rise = riseAt(position, along, lateral, v);
                        const out = Math.abs(lateral.getX(v)) - half.getX(v);
                        assert.ok(rise >= -5e-4 && rise <= KERB_PROFILE.height + 5e-4, `${profile}: ${rise.toFixed(4)} m at ${out.toFixed(2)} m`);
                        if (out <= 0.5) {
                            assert.ok(rise <= 0.04 + 5e-4, `${profile}: ${rise.toFixed(4)} m within 0.5 m of the edge`);
                        }
                        assert.ok(normal.getY(v) > 0.7, `${profile}: the top faces up (the lip's 37° included) (${normal.getY(v).toFixed(3)})`);
                    }
                    // The wall: its crest copy equals the top's; its foot goes under the verge.
                    assert.ok(Math.abs(position.getY(wall(k, r, 0)) - position.getY(top(k, r, n - 2))) < 1e-6, 'the wall starts at the outer crest');
                    assert.ok(riseAt(position, along, lateral, wall(k, r, 1)) < 0, 'the outer wall goes under the verge');
                    assert.ok(Math.abs(normal.getY(wall(k, r, 0))) < 0.5, 'the wall faces out, not up (a crisp outer edge)');
                }
                // Paint: one red + white pair per 2 × 0.9 m; a joint on each crest row.
                const s = along.getX(top(k, 0, 0)) - s0;
                const vv = uv.getY(top(k, 0, 0));
                assert.ok(Math.abs(vv - s / (2 * KERB_V3.block)) < 2e-3, `v at ${s.toFixed(2)} m`);
                const crest = Math.abs(s / KERB_PROFILE.period - Math.round(s / KERB_PROFILE.period)) < 1e-3;
                if (crest) {
                    assert.ok(Math.abs(vv * 2 - Math.round(vv * 2)) < 2e-3, 'crest rows carry a red/white joint');
                    const height = position.getY(top(k, 0, n - 2)) - position.getY(top(k, 0, 1));
                    crestHeight ??= height;
                    if (profile !== 'ramp') {
                        assert.ok(Math.abs(height - crestHeight) < 0.01, `crest heights repeat every period (${height.toFixed(3)})`);
                    }
                    // The crest row is two vertices (the segment before ends there, this one starts):
                    // their normals differ by the ridge's two slopes, never one averaged normal.
                    if (k > 0 && profile !== 'ramp') {
                        const a = top(k - 1, 1, n - 3);
                        const b = top(k, 0, n - 3);
                        assert.ok(Math.abs(position.getX(a) - position.getX(b)) < 1e-6 && Math.abs(position.getZ(a) - position.getZ(b)) < 1e-6, 'the same crest point');
                        const dz = (normal.getX(a) - normal.getX(b)) ** 2 + (normal.getZ(a) - normal.getZ(b)) ** 2;
                        assert.ok(dz > 1e-4, `${profile}: a crisp crest at ${s.toFixed(2)} m`);
                    }
                }
            }
            geometry.dispose();
        }
    });
}

check('K3: kerb paint white ≈ 0.70 and red ≈ (0.50, 0.04, 0.035) linear', () => {
    const white = new THREE.Color(KERB_PAINT_V3.white);
    const red = new THREE.Color(KERB_PAINT_V3.red);
    assert.ok(Math.abs(white.r - 0.7) < 0.02 && Math.abs(white.g - 0.7) < 0.02, `white ${white.r.toFixed(3)}`);
    assert.ok(Math.abs(red.r - 0.5) < 0.02 && Math.abs(red.g - 0.04) < 0.01 && Math.abs(red.b - 0.035) < 0.01, `red ${red.toArray().map((c) => c.toFixed(3))}`);
});

check('the Nyquist fade uses the paint cycle the geometry lays (1.5 m today, 1.8 m with K1)', () => {
    for (const cycle of [2 * KERB_PROFILE.block, 2 * KERB_V3.block]) {
        assert.equal(kerbNyquistFade(0.5 * cycle * 30, 30, cycle), 1, 'faded at half Nyquist');
        assert.equal(kerbNyquistFade(0.4 * cycle * 30 - 0.01, 30, cycle), 0, 'intact below 40 %');
    }
});

console.log(`${checks} kerb profile checks passed.`);
