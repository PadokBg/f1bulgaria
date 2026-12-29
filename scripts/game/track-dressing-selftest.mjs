/**
 * Self-test of the lazy track dressing (resources/js/game/trackDressing.js,
 * step 7 W2.4, pulled into W1 for the Game chunk's byte budget; the Las
 * Vegas Strip neon since W2, D7-8c).
 *
 *   node scripts/game/track-dressing-selftest.mjs
 *
 * Checks:
 *   1. source contracts: decor.js no longer builds a landmark or imports
 *      three's Water; Game.js fetches the chunk only for a circuit with a
 *      landmark, attaches it like the barriers and #warmup waits for it, and
 *      a failed load or a throwing builder only warns;
 *   2. on Monaco and Suzuka (phone and desktop): the piece joins the track
 *      group, its animation joins the decor animations Game ticks, every mesh
 *      receives a shadow and none casts, desktop Monaco reflects through
 *      Water and the phone gets the plain plane, and the track's dispose()
 *      releases Water's render target;
 *   3. the Strip neon on Las Vegas (phone and desktop; lead decision
 *      D-W2-NEON): it links no program of its own (the facade material's
 *      type, maps, flags, attributes and patch chain, so the same program
 *      key on every tier); one static mesh (no animation, no per-frame hook:
 *      nothing to strobe) on real walls of the Strip, never over the road,
 *      every quad facing its normal; the same layout on both tiers and on
 *      every build; a 1024² or 512² atlas with no text and no saturated red
 *      (the flash meter's red rule); nothing by day or without the lit
 *      facades;
 *   4. the Strip's flash design (lead decision D-W2-FLASH), on both tiers: no
 *      thin lit quad and no full-strength stroke (a lit line crosses a
 *      panning view's pixels twice), every tube, blade, glow and bezel under
 *      the flash meter's luminance step at Vegas's exposure and only the four
 *      screens' forms over it, no brighter than the facades' lit windows,
 *      nothing near the bloom threshold, and every pylon's column and box
 *      clear of the OSM trees; under „Без мигащи ефекти“ (the neon's safe
 *      emissive level, decor.js setFlickerSafeStructures, step 7 W3a STR,
 *      LD-3 (b)) every form, the screens' included, under the step;
 *   5. every other circuit: nothing is attached;
 *   6. step 7 W6: on Monaco's harbour of 1,500–2,560 m (W6_HARBOUR) the water
 *      is calm, has no sun glints and mirrors about its own level, the 14
 *      yachts lie in the sheet and clear of the road and of the rows' berths.
 *      The mirror pass runs wherever the chase camera has water within
 *      MIRROR_REACH in its picture and never without; it draws only what the
 *      water can show, keeps every light and puts everything back; where the
 *      scene goes straight to the canvas it does not run and the water shows
 *      one plain colour. Suzuka's wheel shows its face on both roads that run at it.
 *      PENDING while circuits.js still has the old rectangle (HORIZON's line).
 *
 * Until W2 INT lands the Vegas landmark in circuits.js (patch
 * room-dress-circuits.js.md, hunk 1), 3. and 4. run on the same landmark
 * data, VEGAS_NEON, and the first check's name says PENDING: the Strip
 * ships plain until then (GamePageTest's pin from
 * room-dress-GamePageTest.php.md fails instead of this one).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { circuitFor } from '../../resources/js/game/circuits.js';
import { prepareTrack } from '../../resources/js/game/track.js';

/** The Vegas landmark the circuits.js patch adds (lap metres: Sands Avenue's corner to Harmon Avenue's). */
const VEGAS_NEON = Object.freeze({ type: 'neon', from: 3020, to: 5060 });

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

// ── 1. Source contracts ──────────────────────────────────────────────────

check('decor.js builds no landmark; Game.js loads the dressing lazily, only where there is one', () => {
    const decor = readFileSync('resources/js/game/decor.js', 'utf8');
    assert.doesNotMatch(decor, /objects\/Water\.js|buildHarbor|buildFerrisWheel/);
    const game = readFileSync('resources/js/game/Game.js', 'utf8');
    assert.doesNotMatch(game, /^import[^;]*trackDressing/m, 'no static import');
    assert.match(game, /this\.dressingReady = this\.circuit\.landmark\s*\? import\('\.\/trackDressing\.js'\)\.then\(async \(\{ attachDressing \}\) => \{\s*await this\.#landing\(\);/);
    assert.match(game, /attachDressing\(this\.trackGroup, this\.track, this\.circuit, this\.lowPower\);\s*\}\s*\}\)\.catch\(\(error\) => console\.warn\(/);
    // The barriers' builder errors are caught too (the INT review: a throw would reject `ready`).
    // The light on the houses' shaded side (lightNature.js lightWalls) is laid in the same caught task.
    assert.match(game, /tracksideTasks\([^)]*\);\s*while \(work && !this\.disposed && !work\.next\(\)\.done\) \{\s*await this\.#landing\(\);\s*\}\s*(?:if \(work && !this\.disposed\) \{\s*nature\?\.attach\(\);\s*\}\s*)?\/\/ By day: [^\n]*\n\s*const real = realWorldFor\(this\);\s*if \(this\.constructed && !this\.disposed && this\.visualsV2 && !this\.lowPower && !this\.rescueBuilt && !this\.realCity && this\.circuit\.atmosphere\.night !== true && !\(real && this\.circuit\.paintedFronts\)\) \{\s*lightWalls\(this\.trackGroup, !real\);\s*\}\s*\}\)\.catch\(\(error\) => console\.warn\(/);
    const warmup = game.slice(game.indexOf('    async #warmup() {'));
    assert.ok(warmup.indexOf('await this.dressingReady;') > 0 && warmup.indexOf('await this.dressingReady;') < warmup.indexOf('this.cascadedShadows?.refreshMaterials();'), 'awaited before the CSM refresh and the compile');
});

// ── 2.–4. The built pieces ───────────────────────────────────────────────

// A canvas stub that records what the dressing draws: text calls, every colour it paints with, every
// fill (a colour or a gradient's stops, with globalAlpha) and every stroke (its colour, globalAlpha and kind).
const drawn = { text: 0, colours: [], fills: [], strokes: [] };
const recordColour = (value) => {
    if (typeof value === 'string') {
        drawn.colours.push(value);
    }
};
const gradient = (...args) => {
    const stops = [];
    return {
        stops,
        addColorStop: (offset, colour) => {
            stops.push(colour);
            recordColour(colour);
        },
    };
};
function stubCanvas() {
    const canvas = { width: 300, height: 150 };
    const state = { globalAlpha: 1, strokeStyle: '#000000', fillStyle: '#000000' };
    const filled = () => {
        const style = state.fillStyle;
        drawn.fills.push({ colours: typeof style === 'string' ? [style] : style.stops, gradient: typeof style !== 'string', alpha: state.globalAlpha });
    };
    const stroked = (kind) => () => {
        drawn.strokes.push({ colour: state.strokeStyle, alpha: state.globalAlpha, kind });
    };
    const context = new Proxy(
        {
            measureText: (text) => ({ width: String(text).length * 10 }),
            createLinearGradient: gradient,
            createRadialGradient: gradient,
            createPattern: () => ({}),
            getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
            fill: filled,
            fillRect: filled,
            stroke: stroked('path'),
            strokeRect: stroked('rect'),
            fillText: () => {
                drawn.text++;
            },
            strokeText: () => {
                drawn.text++;
            },
        },
        {
            get: (target, key) => (key in target ? target[key] : () => {}),
            set: (target, key, value) => {
                if (key === 'fillStyle' || key === 'strokeStyle') {
                    recordColour(value);
                }
                if (key === 'globalAlpha' || key === 'strokeStyle' || key === 'fillStyle') {
                    state[key] = value;
                }
                target[key] = value;
                return true;
            },
        }
    );
    canvas.getContext = () => context;
    return canvas;
}
/** Relative luminance (linear light) of '#rrggbb'. */
const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((k) => {
        const c = parseInt(hex.slice(k, k + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
// Game.js's bloom threshold (linear scene luminance; the bloom pass runs before the exposure) and the flash
// meter's luminance step (output luminance, after the exposure), with a tenth of the step as margin.
const BLOOM_THRESHOLD = Number(/const BLOOM = \{[^}]*threshold: ([0-9.]+)/.exec(readFileSync('resources/js/game/Game.js', 'utf8'))?.[1]);
const { FLASH_RULES } = await import('./lib/flash-meter.mjs');
const UNDER_STEP = FLASH_RULES.luminanceStep * 0.9;
globalThis.document = { createElement: stubCanvas };
const { buildTrackMeshes } = await import('../../resources/js/game/mesh.js');
const { attachDressing } = await import('../../resources/js/game/trackDressing.js');

const index = JSON.parse(readFileSync('public/game-tracks/index.json', 'utf8'));
const SLUGS = (index.tracks ?? index).map((entry) => entry.slug ?? entry);
const landmarked = SLUGS.filter((slug) => circuitFor(slug).landmark);
const vegasLandmark = circuitFor('vegas').landmark;
const vegasNote = vegasLandmark ? '' : '; PENDING INT: Vegas is not in circuits.js yet (room-dress-circuits.js.md hunk 1), so the Strip ships plain; checked on VEGAS_NEON';

check(`the landmarks are Monaco's harbour, Suzuka's ferris wheel, the Strip's neon and the two night marks (${landmarked.join(', ')}${vegasNote})`, () => {
    assert.deepEqual(
        landmarked.map((slug) => `${slug}:${circuitFor(slug).landmark.type}`).sort(),
        ['marina_bay:towers', 'monaco:harbor', 'suzuka:ferris_wheel', 'yas_marina:hotel', ...(vegasLandmark ? ['vegas:neon'] : [])].sort()
    );
    if (vegasLandmark) {
        assert.deepEqual({ ...vegasLandmark }, { ...VEGAS_NEON }, 'the Strip runs from Sands Avenue to Harmon Avenue');
    }
});

const facadesOf = (group) => {
    let facades = null;
    group.traverse((object) => {
        if (facades === null && object.isMesh && object.userData.sight) {
            facades = object;
        }
    });
    return facades;
};

for (const slug of SLUGS) {
    const base = circuitFor(slug);
    const circuit = slug === 'vegas' ? { ...base, landmark: vegasLandmark ?? VEGAS_NEON } : base;
    const data = JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));
    const track = prepareTrack(data, circuit);
    const tiers = circuit.landmark ? [false, true] : [false];
    const neonLayouts = [];
    for (const lowPower of tiers) {
        const tier = lowPower ? 'phone' : 'desktop';
        // With the houses' storeys, as the game hands them over (step 7 W6).
        const group = buildTrackMeshes(track, circuit, { lowPower, visualsV2: true, landmarks: data.landmarks });
        const animations = group.userData.animations.length;
        const disposables = group.userData.disposables.length;
        const children = group.children.length;
        drawn.text = 0;
        drawn.colours.length = 0;
        drawn.fills.length = 0;
        drawn.strokes.length = 0;
        const piece = attachDressing(group, track, circuit, lowPower);

        if (!circuit.landmark) {
            check(`${slug}: no landmark, nothing attached`, () => {
                assert.equal(piece, null);
                assert.equal(group.children.length, children);
                assert.equal(group.userData.animations.length, animations);
            });
            continue;
        }

        if (circuit.landmark.type === 'neon') {
            const mesh = piece?.children[0];
            const facades = facadesOf(group);
            check(`${slug} ${tier}: the Strip neon is one static mesh in the group, receiving and casting no shadow`, () => {
                assert.ok(piece?.isGroup && piece.parent === group && piece.name === 'strip-neon');
                assert.equal(piece.children.length, 1);
                assert.ok(mesh.isMesh && !mesh.isInstancedMesh && !mesh.isBatchedMesh && !mesh.isSkinnedMesh);
                assert.equal(mesh.receiveShadow, true);
                assert.equal(mesh.castShadow, false);
                assert.equal(group.userData.animations.length, animations, 'no animation: a static sign cannot strobe');
                assert.ok(!Object.hasOwn(mesh, 'onBeforeRender') && !Object.hasOwn(piece, 'onBeforeRender'), 'no per-frame hook either');
                assert.equal(group.userData.disposables.length, disposables, 'its GPU resources are all in the scene (Game.dispose walks them)');
            });
            check(`${slug} ${tier}: the neon links no program of its own (D-W2-NEON: the facade's type, maps, flags, attributes and patch chain)`, () => {
                const a = mesh.material;
                const b = facades.material;
                assert.equal(a.type, b.type);
                assert.ok(a.map && a.emissiveMap && b.map && b.emissiveMap, 'both maps on both');
                assert.equal(a.map, a.emissiveMap, 'one atlas: colour and glow');
                assert.equal(a.map.channel, b.map.channel);
                assert.equal(a.emissiveMap.channel, b.emissiveMap.channel);
                for (const key of ['transparent', 'alphaTest', 'alphaHash', 'alphaToCoverage', 'blending', 'side', 'vertexColors', 'fog', 'flatShading', 'toneMapped', 'dithering', 'premultipliedAlpha', 'wireframe', 'envMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'lightMap', 'bumpMap', 'alphaMap', 'displacementMap']) {
                    assert.equal(a[key] ?? null, b[key] ?? null, key);
                }
                assert.deepEqual(a.defines, b.defines);
                assert.equal(a.customProgramCacheKey(), b.customProgramCacheKey());
                assert.deepEqual(a.userData.patches.map((patch) => patch.key), b.userData.patches.map((patch) => patch.key));
                assert.ok(a.userData.patches.length > 0, 'the facade roof patch, at least');
                assert.deepEqual(Object.keys(mesh.geometry.attributes).sort(), ['normal', 'position', 'uv']);
                assert.deepEqual(Object.keys(facades.geometry.attributes).sort(), ['normal', 'position', 'uv']);
                assert.deepEqual(Object.keys(mesh.geometry.morphAttributes), []);
                assert.ok(a.polygonOffset && a.polygonOffsetFactor < 0, 'drawn in front of its wall');
                assert.equal(a.map.colorSpace, b.map.colorSpace);
            });
            check(`${slug} ${tier}: every quad is on the Strip, off the road and faces its normal`, () => {
                const position = mesh.geometry.attributes.position.array;
                const normal = mesh.geometry.attributes.normal.array;
                const indexArray = mesh.geometry.index.array;
                const { from, to } = circuit.landmark;
                const nearest = (x, z) => {
                    let best = Infinity;
                    let bi = 0;
                    for (let i = 0; i < track.count; i++) {
                        const d = (track.xs[i] - x) ** 2 + (track.zs[i] - z) ** 2;
                        if (d < best) {
                            best = d;
                            bi = i;
                        }
                    }
                    return { i: bi, s: bi * track.spacing, d: Math.sqrt(best) };
                };
                for (let v = 0; v < position.length; v += 3) {
                    const { i, d } = nearest(position[v], position[v + 2]);
                    assert.ok(d >= track.halfWidths[i] + 2, `vertex ${v / 3} ${d.toFixed(2)} m from the centreline: over the road`);
                }
                // A quad's centre: a wall's middle (whose nearest station is on the Strip, 170 m off at most: NEON.reach), a
                // pylon, or one of a wall's ends, half the wall farther.
                const edges = facades.userData.sight.rings.flatMap((ring) => ring.map(([x, z], k) => Math.hypot(ring[(k + 1) % ring.length][0] - x, ring[(k + 1) % ring.length][1] - z)));
                const end = Math.max(...edges) / 2 + 10;
                for (let v = 0; v < position.length; v += 12) {
                    const x = (position[v] + position[v + 3] + position[v + 6] + position[v + 9]) / 4;
                    const z = (position[v + 2] + position[v + 5] + position[v + 8] + position[v + 11]) / 4;
                    const { s, d } = nearest(x, z);
                    assert.ok(s >= from - end && s <= to + end && d <= 170 + end, `quad ${v / 12} at lap metre ${s}, ${d.toFixed(0)} m out`);
                }
                for (let t = 0; t < indexArray.length; t += 3) {
                    const [i0, i1, i2] = [indexArray[t] * 3, indexArray[t + 1] * 3, indexArray[t + 2] * 3];
                    const e1 = [position[i1] - position[i0], position[i1 + 1] - position[i0 + 1], position[i1 + 2] - position[i0 + 2]];
                    const e2 = [position[i2] - position[i0], position[i2 + 1] - position[i0 + 1], position[i2 + 2] - position[i0 + 2]];
                    const cross = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
                    const facing = cross[0] * normal[i0] + cross[1] * normal[i0 + 1] + cross[2] * normal[i0 + 2];
                    assert.ok(facing > 0, `triangle ${t / 3} is wound against its normal`);
                }
            });
            const stats = mesh.geometry.userData.neon;
            check(`${slug} ${tier}: the Strip is dressed (${JSON.stringify(stats)}), with a ${lowPower ? 512 : 1024}² atlas`, () => {
                assert.ok(stats.walls >= 80 && stats.bands === stats.walls, 'a tube on every wall');
                assert.ok(stats.crowns > 0 && stats.crowns < stats.walls, 'and one under the roof of the tall ones only');
                assert.ok(stats.screens >= 8 && stats.blades >= 10 && stats.pylons >= 6);
                assert.ok(!('corners' in stats), 'no corner lines (D-W2-FLASH: vertical lines sweep across a panning view)');
                const image = mesh.material.map.image;
                assert.equal(image.width, lowPower ? 512 : 1024);
                assert.equal(image.height, image.width);
                assert.equal(mesh.material.map.colorSpace, 'srgb');
            });
            check(`${slug} ${tier}: every tube lies under the roof of its house, no blade hangs on a low one, and houses of one height wear several colours`, () => {
                const { rings, tops } = facades.userData.sight;
                const position = mesh.geometry.attributes.position.array;
                const uv = mesh.geometry.attributes.uv.array;
                const houseAt = (x, z) => {
                    let found = -1;
                    let near = Infinity;
                    rings.forEach((ring, r) => {
                        ring.forEach(([ax, az], k) => {
                            const [bx, bz] = ring[(k + 1) % ring.length];
                            const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2)));
                            const d = Math.hypot(x - ax - t * (bx - ax), z - az - t * (bz - az));
                            if (d < near) {
                                near = d;
                                found = r;
                            }
                        });
                    });
                    return { r: found, near };
                };
                const colours = new Map();
                let blades = 0;
                for (let v = 0; v < position.length; v += 12) {
                    const [x, z] = [0, 2].map((axis) => (position[v + axis] + position[v + 6 + axis]) / 2);
                    const [y0, y1] = [position[v + 1], position[v + 7]];
                    const width = Math.hypot(position[v + 3] - position[v], position[v + 5] - position[v + 2]);
                    const { r, near } = houseAt(x, z);
                    const storeys = Math.round((tops[r] - group.userData.sampler.heightAt(...[0, 1].map((k) => rings[r].reduce((sum, p) => sum + p[k], 0) / rings[r].length)) + 0.4) / 4);
                    if (Math.abs(y1 - y0 - 1.6) < 1e-3 && near < 0.3) {
                        assert.ok(y1 <= tops[r] - 0.4, `a tube ${(y1 - tops[r]).toFixed(1)} m over the roof of house ${r}`);
                        if (y1 < tops[r] - 0.7 || storeys < 7) {
                            const seen = colours.get(storeys) ?? { houses: new Set(), cells: new Set() };
                            seen.houses.add(r);
                            seen.cells.add(`${uv[(v / 3) * 2]} ${uv[(v / 3) * 2 + 1]}`);
                            colours.set(storeys, seen);
                        }
                    } else if (Math.abs(y1 - y0 - 12) < 1e-3 && Math.abs(width - 3) < 1e-3 && near < 4) {
                        blades++;
                        assert.ok(storeys >= 3, `a blade on house ${r} of ${storeys} storeys`);
                    }
                }
                assert.ok(blades >= 20, `${blades} faces of blades`);
                for (const [storeys, { houses, cells }] of colours) {
                    assert.ok(houses.size < 6 || cells.size >= 3, `${houses.size} houses of ${storeys} storeys in ${cells.size} colours`);
                }
            });
            check(`${slug} ${tier}: the atlas draws no text and no saturated red`, () => {
                assert.equal(drawn.text, 0, 'no names, no words');
                const hexes = [...new Set(drawn.colours.filter((colour) => /^#[0-9a-f]{6}$/i.test(colour)))];
                assert.ok(hexes.length >= 8, `${hexes.length} colours`);
                const linear = (byte) => {
                    const c = byte / 255;
                    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
                };
                for (const hex of hexes) {
                    const [r, g, b] = [1, 3, 5].map((k) => linear(parseInt(hex.slice(k, k + 2), 16)));
                    const sum = r + g + b;
                    assert.ok(sum < 0.05 || r / sum < 0.8, `${hex} is a saturated red (flash meter: R / (R + G + B) ≥ 0.8)`);
                }
            });
            check(`${slug} ${tier}: the flash design (D-W2-FLASH): no thin lit quad; tubes, blades, glows and bezels under the `
                + `meter's step and only the four screen forms over it, no brighter than lit windows; pylons clear of the trees`, () => {
                const intensity = mesh.material.emissiveIntensity;
                const exposure = circuit.atmosphere.exposure;
                const position = mesh.geometry.attributes.position.array;
                const uv = mesh.geometry.attributes.uv.array;
                assert.ok(BLOOM_THRESHOLD > 1, `Game.js BLOOM.threshold read: ${BLOOM_THRESHOLD}`);
                // A quad under 1 m across is structure (a blade's edge, a box's side): one texel, the dark board.
                const singleTexels = new Set();
                const quads = [];
                for (let q = 0; q < position.length / 12; q++) {
                    const corner = (k) => [position[q * 12 + k * 3], position[q * 12 + k * 3 + 1], position[q * 12 + k * 3 + 2]];
                    const [a, b, , d] = [0, 1, 2, 3].map(corner);
                    const across = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
                    const up = Math.hypot(d[0] - a[0], d[1] - a[1], d[2] - a[2]);
                    const texels = new Set([0, 1, 2, 3].map((k) => `${uv[q * 8 + k * 2]},${uv[q * 8 + k * 2 + 1]}`));
                    if (texels.size === 1) {
                        singleTexels.add([...texels][0]);
                    }
                    if (Math.min(across, up) < 1) {
                        assert.equal(texels.size, 1, `quad ${q}, ${Math.min(across, up).toFixed(2)} m across, samples a line of the atlas`);
                    }
                    quads.push({ a, across, up, cx: (a[0] + b[0] + corner(2)[0] + d[0]) / 4, cz: (a[2] + b[2] + corner(2)[2] + d[2]) / 4 });
                }
                assert.equal(singleTexels.size, 1, 'every single-texel quad samples the same (dark) texel');
                // What the atlas emits after Vegas's exposure: the flash meter reads output luminance, a tenth of the maximum is a step.
                const lightOf = (hex, alpha = 1) => luminance(hex) * alpha ** 2.2 * intensity * exposure;
                // Strokes over black (sRGB alpha): a bezel alone, a form's glow as the run of strokes drawn one over the other in
                // its colour. Every one faint, every one under the step.
                assert.ok(drawn.strokes.some((s) => s.kind === 'rect') && drawn.strokes.some((s) => s.kind === 'path'), 'the bezels and the glows were recorded');
                const layers = [];
                for (const stroke of drawn.strokes) {
                    assert.ok(stroke.alpha < 1, `a full ${stroke.colour} stroke: a lit line`);
                    const last = layers.at(-1);
                    if (stroke.kind === 'path' && last?.kind === 'path' && last.colour === stroke.colour) {
                        last.alpha = 1 - (1 - last.alpha) * (1 - stroke.alpha);
                    } else {
                        layers.push({ ...stroke });
                    }
                }
                for (const { colour, alpha } of layers) {
                    assert.ok(lightOf(colour, alpha) <= UNDER_STEP, `a glow of ${colour} at α ${alpha.toFixed(2)} reaches ${lightOf(colour, alpha).toFixed(3)}, over the meter's step`);
                }
                // Fills: the gradients (the tubes, the column's spill) under the step; solid fills over it are the screens'
                // four forms only, under the lit windows (~0.3), and nothing nears the bloom threshold (linear, before the exposure).
                const over = new Set();
                for (const fill of drawn.fills) {
                    for (const colour of fill.colours) {
                        assert.ok(luminance(colour) * intensity < BLOOM_THRESHOLD, `${colour} × ${intensity} emits over bloom's threshold ${BLOOM_THRESHOLD}`);
                        const out = lightOf(colour, fill.alpha);
                        assert.ok(!fill.gradient || out <= UNDER_STEP, `a tube or spill stop ${colour} reaches ${out.toFixed(3)}, over the meter's step (${FLASH_RULES.luminanceStep})`);
                        assert.ok(out <= 0.25, `${colour} reaches ${out.toFixed(3)}, brighter than the facades' lit windows`);
                        if (out > UNDER_STEP) {
                            over.add(colour);
                        }
                    }
                }
                assert.ok(drawn.fills.filter((f) => f.gradient).length >= 9, 'eight band rows and the spill were drawn as gradients');
                assert.equal(over.size, 4, `the four screens' forms cross the step, nothing else (${[...over].join(' ')})`);
                // „Без мигащи ефекти“ (W3a STR, LD-3 (b)): at the safe level no form reaches the step, so no neon form can make a transition.
                const safe = mesh.userData.flickerSafeIntensity?.[1];
                assert.ok(safe > 0 && safe < intensity, `the neon's safe level ${safe} under its lit ${intensity}`);
                for (const fill of drawn.fills) {
                    for (const colour of fill.colours) {
                        const dimmed = (lightOf(colour, fill.alpha) * safe) / intensity;
                        assert.ok(dimmed <= UNDER_STEP, `under the toggle ${colour} still reaches ${dimmed.toFixed(3)}, over the meter's step`);
                    }
                }
                // Pylons: a 1.2 m × 13.2 m column (four quads) under a 12 × 6 m box 13 m up; columns ≥ 6 m and box corners ≥ 4 m from an OSM tree.
                const trees = track.landmarks?.trees ?? [];
                const columns = quads.filter((q) => Math.abs(q.across - 1.2) < 0.01 && Math.abs(q.up - 13.2) < 0.01);
                assert.equal(columns.length, stats.pylons * 4, 'four column faces a pylon');
                for (const column of columns) {
                    const boxes = quads.filter((q) => Math.abs(q.across - 12) < 0.01 && Math.abs(q.up - 6) < 0.01 && Math.abs(q.a[1] - column.a[1] - 13) < 0.01 && Math.hypot(q.cx - column.cx, q.cz - column.cz) < 8);
                    assert.equal(boxes.length, 2, 'a screen front and back above every column');
                    for (const [tx, tz] of trees) {
                        assert.ok(Math.hypot(tx - column.cx, tz - column.cz) >= 6, `a pylon column ${Math.hypot(tx - column.cx, tz - column.cz).toFixed(1)} m from a tree`);
                        for (const box of boxes) {
                            const ends = [[box.a[0], box.a[2]], [2 * box.cx - box.a[0], 2 * box.cz - box.a[2]]];
                            for (const [ex, ez] of ends) {
                                assert.ok(Math.hypot(tx - ex, tz - ez) >= 4, `a pylon box end ${Math.hypot(tx - ex, tz - ez).toFixed(1)} m from a tree`);
                            }
                        }
                    }
                }
            });
            neonLayouts.push({ tier, stats, position: Array.from(mesh.geometry.attributes.position.array) });

            if (!lowPower) {
                check(`${slug}: the same layout on every build`, () => {
                    const again = attachDressing(buildTrackMeshes(track, circuit, { lowPower, visualsV2: true, landmarks: data.landmarks }), track, circuit, lowPower);
                    assert.deepEqual(Array.from(again.children[0].geometry.attributes.position.array), Array.from(mesh.geometry.attributes.position.array));
                });
                check(`${slug}: nothing by day, nothing without the lit facades`, () => {
                    const day = { ...circuit, atmosphere: { ...circuit.atmosphere, night: false } };
                    const dayGroup = buildTrackMeshes(track, day, { lowPower, visualsV2: true });
                    const before = dayGroup.children.length;
                    assert.equal(attachDressing(dayGroup, track, day, lowPower), null);
                    assert.equal(dayGroup.children.length, before);
                    const bare = buildTrackMeshes(track, circuit, { lowPower, visualsV2: true, landmarks: data.landmarks });
                    const plain = facadesOf(bare);
                    plain.parent.remove(plain);
                    assert.equal(attachDressing(bare, track, circuit, lowPower), null);
                });
            }
            continue;
        }

        if (['towers', 'hotel'].includes(circuit.landmark.type)) {
            check(`${slug} ${tier}: the night mark is one static mesh of the backdrop's program, dim, and clear of the road`, () => {
                assert.ok(piece?.isGroup && piece.parent === group && piece.name === 'night-mark');
                assert.equal(piece.children.length, 1);
                assert.equal(group.userData.animations.length, animations, 'nothing moves: it cannot flash');
                const [mesh] = piece.children;
                const { material } = mesh;
                assert.ok(material.isMeshBasicMaterial && material.vertexColors && !material.fog && !material.map && material.side === 2, 'backdrop.js unlit(), drawn from both sides');
                const { position, color } = mesh.geometry.attributes;
                let bright = 0;
                for (let v = 0; v < position.count; v++) {
                    bright += 0.2126 * color.getX(v) + 0.7152 * color.getY(v) + 0.0722 * color.getZ(v) > 0.13 ? 1 : 0;
                    for (let i = 0; i < track.count; i++) {
                        const away = Math.hypot(position.getX(v) - track.xs[i], position.getZ(v) - track.zs[i]);
                        assert.ok(away > 20 || position.getY(v) - track.ys[i] > 12, `${(position.getY(v) - track.ys[i]).toFixed(1)} m over the road`);
                    }
                }
                // The deck's edge alone, some 700 m away.
                assert.ok(bright / position.count < (circuit.landmark.type === 'towers' ? 0.05 : 1e-9), `${bright} of ${position.count} corners are bright`);
            });
            continue;
        }

        check(`${slug} ${tier}: the ${circuit.landmark.type} joins the group, ticks with the decor, receives and casts no shadow`, () => {
            assert.ok(piece?.isGroup && piece.parent === group);
            assert.equal(group.userData.animations.length, animations + 1);
            let meshes = 0;
            piece.traverse((object) => {
                if (object.isMesh) {
                    meshes++;
                    assert.equal(object.receiveShadow, true, `${object.type} receives`);
                    assert.equal(object.castShadow, false, `${object.type} casts none`);
                }
            });
            assert.ok(meshes >= 2, `${meshes} meshes`);
            group.userData.animations.at(-1)(1 / 60);
        });

        if (circuit.landmark.type === 'harbor') {
            check(`${slug} ${tier}: ${lowPower ? 'a plain animated plane' : "Water's reflection"}, its target released by the track's dispose()`, () => {
                const water = piece.children[0];
                if (lowPower) {
                    assert.ok(water.material.isMeshStandardMaterial && water.material.normalMap, 'the phone plane');
                    assert.equal(group.userData.disposables.length, disposables);
                    return;
                }
                assert.ok(water.material.isShaderMaterial && water.material.uniforms.mirrorSampler, 'Water');
                assert.ok(water.material.uniforms.time.value > 0, 'the waves move');
                assert.equal(group.userData.disposables.length, disposables + 1);
                const target = water.material.uniforms.mirrorSampler.value.renderTarget;
                let released = false;
                target.addEventListener('dispose', () => {
                    released = true;
                });
                group.userData.dispose();
                assert.ok(released, 'the mirror target');
            });
        }
    }
    if (neonLayouts.length === 2) {
        check(`${slug}: the phone and the desktop dress the same walls the same way`, () => {
            const [desktop, phone] = neonLayouts;
            assert.deepEqual(phone.stats, desktop.stats);
            for (let v = 0; v < desktop.position.length; v += 3) {
                assert.ok(Math.abs(phone.position[v] - desktop.position[v]) < 1e-3 && Math.abs(phone.position[v + 2] - desktop.position[v + 2]) < 1e-3, `vertex ${v / 3}`);
            }
        });
    }
}

// ── 6. Step 7 W6 ─────────────────────────────────────────────────────────

const THREE = await import('three');
/** Monaco's harbour as W6 lays it (circuits.js). */
const W6_HARBOUR = Object.freeze({ type: 'harbor', along: 1696, side: -1, dist: 220, width: 360, depth: 620, waterY: -3 });
/** The boats of the track file's rows stand up to this far from the road's edge. */
const BERTHS = 150;

{
    const base = circuitFor('monaco');
    const laid = Object.keys(W6_HARBOUR).every((key) => base.landmark[key] === W6_HARBOUR[key]);
    const circuit = { ...base, landmark: { ...base.landmark, ...W6_HARBOUR } };
    const track = prepareTrack(JSON.parse(readFileSync('public/game-tracks/monaco.json', 'utf8')), circuit);
    const { count, spacing, xs, ys, zs, tx, tz, nx, nz, halfWidths } = track;
    const note = laid ? '' : ' (PENDING: circuits.js has the old rectangle)';
    const i0 = Math.round(W6_HARBOUR.along / spacing);
    const [cx, cz] = [xs[i0] + nx[i0] * W6_HARBOUR.side * W6_HARBOUR.dist, zs[i0] + nz[i0] * W6_HARBOUR.side * W6_HARBOUR.dist];
    /** A plan point in the sheet's own axes, metres from its middle. */
    const inSheet = (x, z) => [(x - cx) * nx[i0] + (z - cz) * nz[i0], (x - cx) * tx[i0] + (z - cz) * tz[i0]];
    const pieces = {};
    for (const lowPower of [false, true]) {
        const tier = lowPower ? 'phone' : 'desktop';
        const group = buildTrackMeshes(track, circuit, { lowPower, visualsV2: true });
        const piece = attachDressing(group, track, circuit, lowPower);
        const [water, yachts] = piece.children;
        pieces[tier] = yachts;
        check(`monaco ${tier}: W6's harbour${note}: calm water that lies level, no sun glints, 14 yachts in the outer basin`, () => {
            // three's Water mirrors about the mesh's +z.
            assert.ok(new THREE.Vector3(0, 0, 1).applyQuaternion(water.quaternion).y > 0.9999, 'its +z looks up');
            if (!lowPower) {
                assert.equal(water.material.uniforms.sunColor.value.getHex(), 0, 'the sun lights no spark');
            }
            const { data } = (lowPower ? water.material.normalMap : water.material.uniforms.normalSampler.value).image;
            let steepest = 0;
            for (let t = 0; t < data.length; t += 4) {
                const [a, b, up] = [0, 1, 2].map((k) => (data[t + k] / 255) * 2 - 1);
                steepest = Math.max(steepest, Math.hypot(a, b) / up);
            }
            assert.ok(steepest > 0.02 && steepest < 0.062, `waves of ${THREE.MathUtils.radToDeg(Math.atan(steepest)).toFixed(1)} degrees: over 3.5 a ripple passes the flash meter's step`);
            assert.equal(yachts.count, 14);
            const matrix = new THREE.Matrix4();
            const spot = new THREE.Vector3();
            for (let n = 0; n < yachts.count; n++) {
                yachts.getMatrixAt(n, matrix);
                spot.setFromMatrixPosition(matrix);
                const [u, v] = inSheet(spot.x, spot.z);
                assert.ok(Math.abs(u) <= W6_HARBOUR.width / 2 - 8 && Math.abs(v) <= W6_HARBOUR.depth / 2 - 8, `yacht ${n} at ${u.toFixed(0)}, ${v.toFixed(0)} m of the sheet's middle`);
                for (const [east, south] of [[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8]]) {
                    const land = group.userData.sampler.heightAt(spot.x + east, spot.z + south);
                    assert.ok(land < W6_HARBOUR.waterY, `yacht ${n} aground: land ${land.toFixed(1)} m`);
                }
                const edge = Math.min(...Array.from(xs, (x, i) => Math.hypot(x - spot.x, zs[i] - spot.z) - halfWidths[i]));
                assert.ok(edge > BERTHS + 4, `yacht ${n}: ${edge.toFixed(0)} m from the road's edge, the rows' boats lie up to ${BERTHS}`);
            }
        });
        if (lowPower) {
            continue;
        }
        // The scene as Game hangs it: the player's car holds a light (carEffects.js, the exhaust), a rival holds none, the ghost is off.
        const scene = new THREE.Scene();
        const sky = new THREE.Group();
        sky.name = 'atmosphere';
        sky.add(new THREE.Sprite());
        const body = new THREE.Group();
        body.add(new THREE.Mesh(), new THREE.PointLight());
        const [car, rival, ghost] = [body, new THREE.Mesh(), new THREE.Mesh()].map((part) => new THREE.Group().add(new THREE.Mesh(), part));
        ghost.visible = false;
        scene.add(new THREE.HemisphereLight(), new THREE.DirectionalLight(), sky, group, car, rival, ghost);
        const states = () => {
            const out = [];
            scene.traverse((object) => out.push([object, object.visible]));
            return out;
        };
        const untouched = states(); // before the first pass
        water.updateMatrixWorld();
        const { mirrorSampler } = water.material.uniforms;
        const mirror = mirrorSampler.value;
        let renders = 0;
        let inPass = null;
        // What the scene is drawn into: the composer's target or lightweightAa's; null: straight to the canvas (tier R, Low).
        let target = {};
        const renderer = {
            xr: { enabled: false }, shadowMap: { autoUpdate: true }, state: { buffers: { depth: { setMask() {} } }, viewport() {} }, autoClear: true, outputColorSpace: 'srgb', toneMapping: 0,
            getRenderTarget: () => target, setRenderTarget() {}, clear() {},
            render(shown) {
                renders++;
                inPass = [];
                shown.traverseVisible((object) => inPass.push(object));
            },
        };
        const camera = new THREE.PerspectiveCamera(57, 16 / 9, 0.5, 2200);
        const chaseAt = (i) => {
            camera.position.set(xs[i] - tx[i] * 8.8, ys[i] + 3.35, zs[i] - tz[i] * 8.8);
            camera.lookAt(xs[i] + tx[i] * 12, ys[i] + 0.9, zs[i] + tz[i] * 12);
            camera.updateMatrixWorld();
            renders = 0;
            water.onBeforeRender(renderer, scene, camera);
            const { eye } = water.material.uniforms;
            assert.ok(eye.value.distanceTo(camera.position) < 1e-6, `at ${(i * spacing).toFixed(0)} m the water is shaded from ${eye.value.toArray().map((v) => v.toFixed(0))}, not from the camera`);
        };
        const colourOf = (texture) => Array.from(texture.image.data, (byte) => byte / 255);

        check(`monaco ${tier}: the mirror pass runs where the chase camera has water within 130 m in its picture, and nowhere else`, () => {
            const frustum = new THREE.Frustum();
            const point = new THREE.Vector3();
            let seen = 0;
            let passes = 0;
            for (let i = 0; i < count; i += 5) {
                chaseAt(i);
                frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
                let nearest = Infinity;
                let visible = false;
                for (let u = -180; u <= 180; u += 20) {
                    for (let v = -310; v <= 310; v += 20) {
                        point.set(cx + nx[i0] * u + tx[i0] * v, W6_HARBOUR.waterY, cz + nz[i0] * u + tz[i0] * v);
                        nearest = Math.min(nearest, point.distanceTo(camera.position));
                        visible ||= frustum.containsPoint(point);
                    }
                }
                if (visible && nearest < 120) {
                    seen++;
                    assert.equal(renders, 1, `at ${(i * spacing).toFixed(0)} m the water is in view, ${nearest.toFixed(0)} m off, and its mirror stands still`);
                }
                if (nearest > 145 || !visible) {
                    assert.equal(renders, 0, `at ${(i * spacing).toFixed(0)} m the water is ${nearest.toFixed(0)} m off${visible ? '' : ' and out of the picture'}: no second render`);
                }
                if (nearest > 145) {
                    assert.notEqual(mirrorSampler.value, mirror, `at ${(i * spacing).toFixed(0)} m the water shows the mirror's last picture`);
                }
                passes += renders;
            }
            assert.ok(seen > 40 && passes <= 90, `${seen} of ${Math.ceil(count / 5)} places see it, ${passes} mirror passes`);
        });

        check(`monaco ${tier}: the mirror draws the land, the trees, the hills, the houses and the yachts, every light stays on, and all is put back`, () => {
            const lights = untouched.filter(([object]) => object.isLight).length;
            target = {};
            chaseAt(Math.round(1700 / spacing));
            assert.equal(renders, 1);
            const kept = new Set();
            for (const child of [sky, piece, ...group.children.filter((each) => each.userData.sight || ['backdrop', 'terrain-layer', 'vegetation'].includes(each.name))]) {
                child.traverse((object) => kept.add(object));
            }
            const drawn = inPass.filter((object) => object.isMesh || object.isSprite);
            assert.deepEqual(drawn.filter((object) => !kept.has(object)).map((object) => object.name || object.type), [], 'nothing else');
            assert.ok(group.children.some((each) => each.userData.sight && inPass.includes(each)), 'the houses');
            assert.ok(drawn.length >= 8 && drawn.length <= 16, `${drawn.length} draws at most`);
            assert.equal(inPass.filter((object) => object.isLight).length, lights, 'the number of lights is in every program\'s key');
            const changed = states().filter(([object, visible], n) => object !== untouched[n][0] || visible !== untouched[n][1]);
            assert.deepEqual(changed.map(([object]) => object.name || object.type), [], 'all visible as before the first pass');
        });

        check(`monaco ${tier}: straight to the canvas (tier R, Low) no mirror pass, which would link every program again: half the colour of the flat sheets instead`, () => {
            target = null;
            const haze = new THREE.Color(0x2f5867).lerp(new THREE.Color(circuit.atmosphere.fogColor), 0.17).toArray();
            for (let i = 0; i < count; i += 5) {
                chaseAt(i);
                assert.equal(renders, 0, `at ${(i * spacing).toFixed(0)} m`);
                assert.ok(colourOf(mirrorSampler.value).slice(0, 3).every((share, k) => Math.abs(share - haze[k] / 2) < 0.003), 'half of the haze, linear');
            }
            // Auto drops the composer in the middle of a race and lightweightAa takes over: the mirror comes back.
            target = {};
            const plain = mirrorSampler.value;
            chaseAt(Math.round(1700 / spacing));
            assert.ok(renders === 1 && mirrorSampler.value === mirror, 'the mirror again');

            const released = [];
            for (const [name, resource] of [['mirror', mirror.renderTarget], ['plain', plain]]) {
                resource.addEventListener('dispose', () => released.push(name));
            }
            group.userData.disposables.at(-1).dispose();
            assert.deepEqual(released, ['mirror', 'plain']);
        });
    }
    check('monaco: the yachts are the same on both tiers', () => {
        assert.deepEqual(Array.from(pieces.phone.instanceMatrix.array), Array.from(pieces.desktop.instanceMatrix.array));
    });
}

check('suzuka: the wheel shows its face on the run to the chicane', () => {
    const circuit = circuitFor('suzuka');
    const track = prepareTrack(JSON.parse(readFileSync('public/game-tracks/suzuka.json', 'utf8')), circuit);
    const wheel = attachDressing(buildTrackMeshes(track, circuit, { lowPower: true, visualsV2: true }), track, circuit, true);
    const lap = track.count * track.spacing;
    const shares = [];
    for (const [from, to] of [[4520, 5480]]) {
        for (let s = from; s < to; s += 20) {
            const i = Math.round(s / track.spacing) % track.count;
            const [dx, dz] = [wheel.position.x - track.xs[i], wheel.position.z - track.zs[i]];
            // The wheel's axis is its local z.
            shares.push(Math.abs(dx * Math.sin(wheel.rotation.y) + dz * Math.cos(wheel.rotation.y)) / Math.hypot(dx, dz));
        }
    }
    assert.ok(Math.min(...shares) > 0.88, `at least ${(Math.min(...shares) * 100).toFixed(0)} % of its width`);
});

delete globalThis.document;
console.log(`track-dressing selftest: ${checks} checks passed`);
