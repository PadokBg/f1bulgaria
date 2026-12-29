/**
 * The visor as sprites (visor spec F2 "overlay path", F5, F7): one instanced
 * clip-space draw for every frame the onboard grade cannot draw the visor
 * itself — lowPower (no composer), desktop Low, the governor's composer-off
 * stage and the rare frame where the onboard grade falls back to the chase
 * program. Game hangs `object3D` under the camera and calls update() every
 * onboard frame on those paths (update(null) hides it everywhere else).
 *
 * What it draws, from visor.js's `output`:
 * - dirt: a few marks of the current film's tile window (visorDirt.js
 *   visorDirtSplats(), the same marks the grade samples), chosen in the
 *   order they reveal: dust smears, then bug and drop splats, then gravel
 *   specks, each group in its own share of the fill budget (a smear or a
 *   large drop is drawn smaller to fit one sprite's share). Each is revealed
 *   by the grade's formula against the film's level (dust above
 *   cockpitShared.js DIRT_REVEAL_FLOOR, so a fresh film is clean) and only absorbs
 *   light (black at <= 0.22 alpha: it darkens the scene, never lifts it at
 *   night); during a peel the old film's marks slide off with it;
 * - beads: soft blots, out of focus as so near the eye, showing the flipped
 *   world (upper half the ground, lower half the sky, from the live light
 *   rig); trails as fainter stretched quads; no mist on this path. They tint
 *   the picture behind them and never make it lighter (step 7 W7: the sky's
 *   colour laid over a night road was a pale grey stick). Drawn in the visor's
 *   birth order, oldest first, up to the fill budget: the visor keeps the
 *   beads under that budget on this path (BEADS.overlayFill), so a bead
 *   drawn once stays drawn while it lives;
 * - the film edge during a peel: one tall, faint gradient (desktop paths only).
 *
 * Budget (plan v2 VISOR, lowPower): one draw only while there is something
 * to show (hidden at 0 instances), fill <= 2% of the screen for dirt and
 * <= 5% for beads. Instance data uploads with a full needsUpdate
 * (addUpdateRange allocates).
 *
 * Presentation only (contract V1): it reads the visor output and the light
 * rig and writes its own mesh; renderOrder 120, no depth, multiplying
 * blending (what is behind × (1 − alpha · (1 − colour))), tone mapping and
 * output colour space in the shader so the direct canvas and the linear
 * HalfFloat target both come out right.
 * dispose() frees the geometry, the material and the atlas.
 */

import * as THREE from 'three';

import { DIRT_REVEAL_FLOOR } from './cockpitShared.js';
import { BEADS, DROP_STRIDE, MAX_DROPS, PEEL } from './visor.js';
import { SPECK_STRIDE, SPLAT_STRIDE, visorDirtSplats } from './visorDirt.js';

/** [E] marks estimates to tune on screen. */
export const VISOR_OVERLAY = Object.freeze({
    renderOrder: 120,
    maxSplats: 24,
    maxSpecks: 16,
    /** Share of the screen the dirt and the bead sprites may cover (fill budget). */
    dirtFill: 0.02,
    beadFill: BEADS.overlayFill,
    /**
     * [E] The dirt budget's split, cumulative: dust smears up to smearFill,
     * then bug and drop splats up to splatFill, then gravel specks up to
     * dirtFill, so every kind shows on a dirty film.
     */
    smearFill: 0.0035,
    splatFill: 0.014,
    /** [E] One splat's quad at most: a wider smear or drop is drawn smaller (sigma scaled to fit). */
    maxSpriteFill: 0.0035,
    /** A fully revealed mark darkens by at most this much. */
    dirtAlpha: 0.22,
    /** Bead opacity at the centre; trails at this share of it. [E] */
    beadAlpha: 0.35,
    trailShare: 0.5,
    /** The flipped world: the ground's hemisphere colour × worldGain, the sky's × skyGain (at most 1). [E] */
    worldGain: 0.9,
    skyGain: 1.7,
    /**
     * A sprite quad reaches this many sigma of its Gaussian (the profile is
     * windowed to 0 at the edge; beyond 2 sigma a <= 0.22 mark is < 0.03).
     */
    sigmaReach: 2,
    /** Bead soft edge (defocus margin), screen heights (visor.js BEADS.margin). */
    beadMargin: BEADS.margin,
    /** The film edge during a peel. [E] */
    edgeAlpha: 0.08,
    edgeHalfWidth: 0.02,
    /** Sprites below this alpha are not drawn. */
    minAlpha: 1 / 255,
});

/** Sprite kinds (aSize.z): 0 dust and 1 bug splats (visorDirt's kind), then these. */
const KIND_SPECK = 2;
const KIND_BEAD = 3;
const KIND_TRAIL = 4;
const KIND_EDGE = 5;

const ATLAS_W = 64;
const ATLAS_H = 32;
const CELL = 32;

/**
 * Floats per selected mark: u, v (screen UV at the film's offset), sigma
 * (screen heights, as drawn), elongation, dirX, dirY, kind, reveal level
 * (a splat's rank, a speck's threshold), peak.
 */
const MARK_STRIDE = 9;

/** Selection groups (pickInto). */
const PICK_SMEAR = 0;
const PICK_BUG = 1;
const PICK_SPECK = 2;

const MAX_MARKS = VISOR_OVERLAY.maxSplats + VISOR_OVERLAY.maxSpecks;

/** Selection slots keyed by (offset, aspect): the current film and, during a peel, the old one. */
const SLOTS = 2;

const VERTEX = /* glsl */ `
    attribute vec4 aCenterDir;
    attribute vec4 aSize;
    uniform float uAspect;
    varying vec2 vLocal;
    varying float vKind;
    varying float vAlpha;
    varying float vUp;

    void main() {
        vec2 dir = aCenterDir.zw;
        vec2 across = vec2(-dir.y, dir.x);
        // Offset in screen heights (isotropic), then into NDC.
        vec2 offset = dir * (position.x * aSize.x) + across * (position.y * aSize.y);
        vLocal = position.xy;
        vKind = aSize.z;
        vAlpha = aSize.w;
        vUp = offset.y / max(max(aSize.x, aSize.y), 1e-5);
        gl_Position = vec4(aCenterDir.xy + vec2(offset.x * 2.0 / uAspect, offset.y * 2.0), 0.0, 1.0);
    }
`;

const FRAGMENT = /* glsl */ `
    uniform sampler2D tAtlas;
    uniform vec3 uSky;
    uniform vec3 uGround;
    varying vec2 vLocal;
    varying float vKind;
    varying float vAlpha;
    varying float vUp;

    void main() {
        float bead = vKind > 2.5 && vKind < 4.5 ? 1.0 : 0.0;
        vec2 cell = vLocal * 0.5 + 0.5;
        vec4 atlas = texture2D(tAtlas, vec2((cell.x * float(${CELL - 1}) + 0.5 + bead * float(${CELL})) / float(${ATLAS_W}), (cell.y * float(${CELL - 1}) + 0.5) / float(${ATLAS_H})));
        vec3 color = vec3(0.0);
        if (bead > 0.5) {
            // A bead is a tiny wide-angle lens: the world upside down, a darker rim.
            color = mix(uSky, uGround, smoothstep(-0.25, 0.25, vUp)) * (1.0 - 0.5 * atlas.g);
        } else if (vKind > 4.5) {
            color = uSky;
        }
        gl_FragColor = vec4(color, atlas.r * vAlpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        // Dirt only absorbs: black over the scene darkens it and can never
        // lift it (a fixed tint would glow against a night sky). Forced after
        // the tone mapping, which need not map black to black.
        if (vKind < 2.5) {
            gl_FragColor.rgb = vec3(0.0);
        }
        gl_FragColor.rgb *= gl_FragColor.a;
    }
`;

/**
 * The 64×32 RGBA8 atlas: cell 0 a windowed Gaussian (R), cell 1 a bead (R:
 * soft blot, G: its darker ring).
 *
 * @returns {Uint8Array}
 */
export function buildOverlayAtlas() {
    const data = new Uint8Array(ATLAS_W * ATLAS_H * 4);
    const reach = VISOR_OVERLAY.sigmaReach;
    for (let y = 0; y < CELL; y++) {
        for (let x = 0; x < CELL; x++) {
            const u = (x / (CELL - 1)) * 2 - 1;
            const v = (y / (CELL - 1)) * 2 - 1;
            const d2 = u * u + v * v;
            const window = d2 < 1 ? (1 - d2) * (1 - d2) : 0;
            const gauss = Math.exp(-0.5 * reach * reach * d2) * window;
            const g = (y * ATLAS_W + x) * 4;
            data[g] = Math.round(255 * gauss);
            data[g + 3] = 255;
            const d = Math.sqrt(d2);
            const disc = 1 - smooth(0.3, 1, d);
            const rim = smooth(0.35, 0.8, d) * (1 - smooth(0.8, 1, d));
            const b = (y * ATLAS_W + x + CELL) * 4;
            data[b] = Math.round(255 * disc);
            data[b + 1] = Math.round(255 * rim);
            data[b + 3] = 255;
        }
    }

    return data;
}

/**
 * @param {number} a
 * @param {number} b
 * @param {number} x
 * @returns {number}
 */
function smooth(a, b, x) {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));

    return t * t * (3 - 2 * t);
}

/**
 * @param {number} x
 * @returns {number}
 */
function fract(x) {
    return x - Math.floor(x);
}

/**
 * @param {{lowPower?: boolean}} [options] lowPower drops the film-edge strip.
 *        The bead caps per tier live in visor.js (beadCap); the overlay draws
 *        what the visor hands it.
 * @returns {{
 *   object3D: THREE.Mesh,
 *   update: (visorOutput: import('./visor.js').VisorOutput|null, rig?: {hemisphereSky?: THREE.Color, hemisphereGround?: THREE.Color}|null, aspect?: number) => number,
 *   dispose: () => void,
 *   stats: {count: number, dirtFill: number, beadFill: number},
 * }}
 */
export function createVisorOverlay({ lowPower = false } = {}) {
    // Generated at load (≈40 ms once per page), not mid-race on first dirt.
    const marks = visorDirtSplats();
    const maxInstances = MAX_MARKS + MAX_DROPS + 1;

    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geometry.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1));
    const centerDir = new THREE.InstancedBufferAttribute(new Float32Array(maxInstances * 4), 4);
    const size = new THREE.InstancedBufferAttribute(new Float32Array(maxInstances * 4), 4);
    centerDir.setUsage(THREE.DynamicDrawUsage);
    size.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aCenterDir', centerDir);
    geometry.setAttribute('aSize', size);
    geometry.instanceCount = 0;

    const atlas = new THREE.DataTexture(buildOverlayAtlas(), ATLAS_W, ATLAS_H, THREE.RGBAFormat, THREE.UnsignedByteType);
    atlas.minFilter = THREE.LinearFilter;
    atlas.magFilter = THREE.LinearFilter;
    atlas.generateMipmaps = false;
    atlas.needsUpdate = true;

    const material = new THREE.ShaderMaterial({
        name: 'visorOverlay',
        uniforms: {
            tAtlas: { value: atlas },
            uAspect: { value: 16 / 9 },
            uSky: { value: new THREE.Color(0.5, 0.55, 0.6) },
            uGround: { value: new THREE.Color(0.2, 0.2, 0.18) },
        },
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.DstColorFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
        fog: false,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'visorOverlay';
    mesh.renderOrder = VISOR_OVERLAY.renderOrder;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.matrixAutoUpdate = false;

    // Specks reveal at their own dust level (the grade samples a noise
    // texture for it), mapped into [0.1, 1] like the grade's; fixed per page.
    const speckThreshold = new Float64Array(marks.speckCount);
    for (let i = 0; i < marks.speckCount; i++) {
        speckThreshold[i] = 0.1 + 0.9 * fract(Math.sin((i + 1) * 12.9898) * 43758.5453);
    }
    // The bug level from which the first bug or drop mark can show
    // (smooth(rank − 0.08, …)): below it the dirt pass is skipped.
    let lowestBugRank = 1;
    for (let i = 0; i < marks.count; i++) {
        if (marks.splats[i * SPLAT_STRIDE + 6] > 0.5) {
            lowestBugRank = Math.min(lowestBugRank, marks.splats[i * SPLAT_STRIDE + 7]);
        }
    }
    const bugRevealStart = Math.max(0, lowestBugRank - 0.08);

    // Selections: marks inside each film's view of the tile, fitted to the fill budget.
    const selection = new Float32Array(SLOTS * MAX_MARKS * MARK_STRIDE);
    const selectionCount = new Int32Array(SLOTS);
    const slotKey = new Float64Array(SLOTS * 3).fill(NaN);
    const slotUsed = new Float64Array(SLOTS);
    const picked = new Uint8Array(Math.max(marks.count, marks.speckCount));
    // SERIAL: the LRU clock of the slots; AREA: fill used while picking.
    const scalars = new Float64Array(2);
    const SERIAL = 0;
    const AREA = 1;
    const stats = { count: 0, dirtFill: 0, beadFill: 0 };

    /**
     * Adds up to `limit` marks of one group to slot k in the order they
     * reveal (lowest rank or threshold first), skipping marks outside the
     * film's window and any whose quad would take the used area past
     * `budget`. A splat wider than maxSpriteFill is drawn smaller to fit it.
     * Runs once per film and aspect, not per frame.
     */
    const pickInto = (k, group, limit, offX, offY, aspect, budget) => {
        const isSpeck = group === PICK_SPECK;
        const list = isSpeck ? marks.specks : marks.splats;
        const stride = isSpeck ? SPECK_STRIDE : SPLAT_STRIDE;
        const count = isSpeck ? marks.speckCount : marks.count;
        const wantedKind = group === PICK_BUG ? 1 : 0;
        picked.fill(0);
        let added = 0;
        for (let tries = 0; tries < count && added < limit; tries++) {
            let best = -1;
            let bestKey = Infinity;
            for (let i = 0; i < count; i++) {
                if (picked[i] !== 0) continue;
                if (!isSpeck && (list[i * stride + 6] > 0.5 ? 1 : 0) !== wantedKind) continue;
                const key = isSpeck ? speckThreshold[i] : list[i * stride + 7];
                if (key < bestKey) {
                    bestKey = key;
                    best = i;
                }
            }
            if (best < 0) break;
            picked[best] = 1;
            const o = best * stride;
            // Tile units are isotropic on screen: one tile = `aspect` screen heights.
            let sigma = list[o + 3] * aspect;
            const elongation = isSpeck ? 1 : list[o + 4];
            let reach = VISOR_OVERLAY.sigmaReach * sigma;
            let quad = (4 * reach * reach * elongation) / aspect;
            if (!isSpeck && quad > VISOR_OVERLAY.maxSpriteFill) {
                sigma *= Math.sqrt(VISOR_OVERLAY.maxSpriteFill / quad);
                reach = VISOR_OVERLAY.sigmaReach * sigma;
                quad = VISOR_OVERLAY.maxSpriteFill;
            }
            const extent = reach * elongation;
            // The mark in this film's window of the tile (x: one tile across, y: 1/aspect of it).
            const u = fract(list[o] - offX);
            let v = fract(list[o + 1] - offY) * aspect;
            if (v > 1 + extent && v - aspect > -extent) {
                v -= aspect;
            }
            if (v <= -extent || v >= 1 + extent || scalars[AREA] + quad > budget) continue;
            scalars[AREA] += quad;
            const m = (k * MAX_MARKS + selectionCount[k]) * MARK_STRIDE;
            selection[m] = u;
            selection[m + 1] = v;
            selection[m + 2] = sigma;
            selection[m + 3] = elongation;
            selection[m + 4] = isSpeck ? 1 : Math.cos(list[o + 5]);
            selection[m + 5] = isSpeck ? 0 : Math.sin(list[o + 5]);
            selection[m + 6] = isSpeck ? KIND_SPECK : wantedKind;
            selection[m + 7] = bestKey;
            // Peak of the R byte (the tile's 1.2 gamma) or of the speck.
            selection[m + 8] = isSpeck ? Math.min(Math.max(list[o + 2], 0), 1) : Math.pow(Math.min(Math.max(list[o + 2], 0), 1), 1.2);
            selectionCount[k]++;
            added++;
        }
    };

    /** The slot holding the selection for this film window, rebuilt if neither matches. */
    const slotFor = (offX, offY, aspect) => {
        scalars[SERIAL] += 1;
        for (let k = 0; k < SLOTS; k++) {
            if (slotKey[k * 3] === offX && slotKey[k * 3 + 1] === offY && slotKey[k * 3 + 2] === aspect) {
                slotUsed[k] = scalars[SERIAL];
                return k;
            }
        }
        const k = slotUsed[0] <= slotUsed[1] ? 0 : 1;
        slotKey[k * 3] = offX;
        slotKey[k * 3 + 1] = offY;
        slotKey[k * 3 + 2] = aspect;
        slotUsed[k] = scalars[SERIAL];
        selectionCount[k] = 0;
        scalars[AREA] = 0;
        // Each group in its share: whatever a group leaves goes to the next.
        const splatLimit = VISOR_OVERLAY.maxSplats;
        pickInto(k, PICK_SMEAR, splatLimit, offX, offY, aspect, VISOR_OVERLAY.smearFill);
        pickInto(k, PICK_BUG, splatLimit - selectionCount[k], offX, offY, aspect, VISOR_OVERLAY.splatFill);
        pickInto(k, PICK_SPECK, VISOR_OVERLAY.maxSpecks, offX, offY, aspect, VISOR_OVERLAY.dirtFill);

        return k;
    };

    // Instance i: cd = centre (NDC) and the long axis, sz = half extents
    // along and across (screen heights), kind, alpha. Written in place below,
    // not through a helper: eight doubles handed to a call TurboFan does not
    // inline are eight boxes a frame.
    const cd = centerDir.array;
    const sz = size.array;

    /**
     * @param {import('./visor.js').VisorOutput|null} visor
     * @param {{hemisphereSky?: THREE.Color, hemisphereGround?: THREE.Color}|null} [rig]
     * @param {number} [aspect]
     * @returns {number} Instances drawn
     */
    const update = (visor, rig = null, aspect = 16 / 9) => {
        let n = 0;
        stats.dirtFill = 0;
        stats.beadFill = 0;
        if (visor && visor.enabled === true) {
            const a = aspect > 0 ? aspect : 16 / 9;
            material.uniforms.uAspect.value = a;
            if (rig?.hemisphereSky) {
                const sky = material.uniforms.uSky.value.copy(rig.hemisphereSky).multiplyScalar(VISOR_OVERLAY.skyGain);
                // Over 1 a bead would lighten what is behind it.
                sky.r = Math.min(sky.r, 1);
                sky.g = Math.min(sky.g, 1);
                sky.b = Math.min(sky.b, 1);
            }
            if (rig?.hemisphereGround) {
                material.uniforms.uGround.value.copy(rig.hemisphereGround).multiplyScalar(VISOR_OVERLAY.worldGain);
            }

            // Dirt: the old film while it peels off (sliding), else the current one.
            const peeling = visor.peel >= 0;
            const film = peeling ? visor.peelFilm : visor;
            const offset = peeling ? visor.peelFilm.offset : visor.filmOffset;
            const p = peeling ? Math.min(1, visor.peel) : 0;
            const slide = -PEEL.slide * p * p;
            // Dust + grime reveal above the fresh-film floor, so a fresh or
            // just-pulled film shows nothing (and costs no draw).
            const dustRaw = Math.min(1, Math.max(0, film.dust) + Math.max(0, film.grime));
            const dustLevel = dustRaw > DIRT_REVEAL_FLOOR ? (dustRaw - DIRT_REVEAL_FLOOR) / (1 - DIRT_REVEAL_FLOOR) : 0;
            const bugLevel = Math.min(1, Math.max(0, film.bugs));
            if (dustLevel > 0 || bugLevel > bugRevealStart) {
                const k = slotFor(offset[0], offset[1], a);
                const count = selectionCount[k];
                for (let i = 0; i < count; i++) {
                    const m = (k * MAX_MARKS + i) * MARK_STRIDE;
                    const u = selection[m] + slide;
                    const v = selection[m + 1];
                    const kind = selection[m + 6];
                    // The grade's reveal, smoothstep(from, from + span, level)
                    // written out: a double handed to a call TurboFan does not
                    // inline is boxed. Specks: their threshold ± 0.1 against
                    // the dust level; splats: rank − 0.08 … rank + 0.02, dust
                    // low on the visor, bugs high.
                    const reveal = selection[m + 7];
                    const speck = kind === KIND_SPECK;
                    const level = speck ? dustLevel : dustLevel + (bugLevel - dustLevel) * kind;
                    const from = speck ? reveal - 0.1 : reveal - 0.08;
                    const span = speck ? 0.2 : 0.1;
                    const r = Math.min(1, Math.max(0, (level - from) / span));
                    const low = 1.25 - 0.5 * v;
                    const bias = speck ? low : low + (0.6 + 0.6 * v - low) * kind;
                    let alpha = selection[m + 8] * r * r * (3 - 2 * r) * bias;
                    alpha = Math.min(1, Math.max(0, alpha)) * VISOR_OVERLAY.dirtAlpha;
                    if (alpha < VISOR_OVERLAY.minAlpha || u < -0.2 || u > 1.2) continue;
                    const sigma = selection[m + 2];
                    const reach = VISOR_OVERLAY.sigmaReach * sigma;
                    const w = n * 4;
                    cd[w] = u * 2 - 1;
                    cd[w + 1] = v * 2 - 1;
                    cd[w + 2] = selection[m + 4];
                    cd[w + 3] = selection[m + 5];
                    sz[w] = reach * selection[m + 3];
                    sz[w + 1] = reach;
                    sz[w + 2] = kind;
                    sz[w + 3] = alpha;
                    stats.dirtFill += (4 * reach * reach * selection[m + 3]) / a;
                    n++;
                }
            }

            // Beads and trails, oldest first (the visor's order), within the
            // bead fill budget. The visor keeps them under it on this path;
            // should they overrun it (a hitch, a merge) the youngest wait,
            // so no bead drawn last frame drops out while it lives.
            const drops = visor.drops;
            const dropCount = Math.min(visor.dropCount, MAX_DROPS);
            for (let i = 0; i < dropCount; i++) {
                const o = i * DROP_STRIDE;
                const trail = drops[o + 6] > 0.5;
                const alpha = drops[o + 7] * VISOR_OVERLAY.beadAlpha * (trail ? VISOR_OVERLAY.trailShare : 1);
                if (alpha < VISOR_OVERLAY.minAlpha) continue;
                const along = drops[o + 2] + VISOR_OVERLAY.beadMargin;
                const across = drops[o + 3] + VISOR_OVERLAY.beadMargin;
                const quad = (4 * along * across) / a;
                if (stats.beadFill + quad > VISOR_OVERLAY.beadFill) break;
                stats.beadFill += quad;
                const w = n * 4;
                cd[w] = drops[o] * 2 - 1;
                cd[w + 1] = drops[o + 1] * 2 - 1;
                cd[w + 2] = drops[o + 4];
                cd[w + 3] = drops[o + 5];
                sz[w] = along;
                sz[w + 1] = across;
                sz[w + 2] = trail ? KIND_TRAIL : KIND_BEAD;
                sz[w + 3] = alpha;
                n++;
            }

            // The film edge sweeping across during the peel (not on phones: a
            // full-height strip would overrun their fill budget for 0.16 s).
            if (peeling && !lowPower) {
                const edge = PEEL.edgeStart + slide;
                if (edge > -0.1 && edge < 1.1) {
                    // Tall enough that the Gaussian's fall-off stays off the top and bottom.
                    const w = n * 4;
                    cd[w] = edge * 2 - 1;
                    cd[w + 1] = 0;
                    cd[w + 2] = 0;
                    cd[w + 3] = 1;
                    sz[w] = 1.2;
                    sz[w + 1] = VISOR_OVERLAY.edgeHalfWidth;
                    sz[w + 2] = KIND_EDGE;
                    sz[w + 3] = VISOR_OVERLAY.edgeAlpha;
                    n++;
                }
            }
        }

        geometry.instanceCount = n;
        mesh.visible = n > 0;
        if (n > 0) {
            centerDir.needsUpdate = true;
            size.needsUpdate = true;
        }
        stats.count = n;

        return n;
    };

    let disposed = false;

    return {
        object3D: mesh,
        update,
        stats,
        dispose() {
            if (disposed) return;
            disposed = true;
            mesh.removeFromParent();
            geometry.dispose();
            material.dispose();
            atlas.dispose();
        },
        /** For tests: the resources dispose() frees. */
        resources: { geometry, material, atlas },
    };
}
