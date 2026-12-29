/**
 * The camera's exposure meter (camera-and-lens spec §2.2, ultra plan v2 §5.10):
 * what a broadcast camera's auto-exposure measures in a frame, and how that
 * measurement travels from the GPU to atmosphere.js's integrator.
 *
 * Pure part (this section; Node-safe, no GPU work at import):
 *   - METER: the grid, the tap rule and the weights, shared by the GPU pass
 *     and by calibrate-exposure.mjs's reference meter (U-ATMOS);
 *   - meterWeight(): the CPU twin of one tap's weight;
 *   - packEV / unpackEV and packMeter / unpackMeter: the 4-byte readback format.
 *
 * GPU part (createExposureMeter, further down): stage A reduces the linear HDR
 * frame (before bloom, after GTAO) to a METER.width × rows grid of weighted
 * log2 luminance means, stage B reduces that grid to one RGBA8 texel, and a
 * ring of pixel-pack buffers with fences brings the texel back a few frames
 * later without ever stalling the CPU on the GPU.
 *
 * The meter reads scene-linear colour before exposure, so exposure never
 * feeds back into it: the loop is open and the readback lag cannot make it
 * unstable (§2.1). Bloom and the lens flare are never metered.
 *
 * Game loads this module lazily (the meter runs on M/H/U with visualsV2 only),
 * so it adds nothing to the Game chunk.
 */

import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

/**
 * The meter's constants.
 *
 * - width, height: stage A's grid at 16:9; the rows follow the aspect
 *   (meterGridSize). Each grid texel averages taps × taps texels of its
 *   ~30 × 30 px cell.
 * - bands: stage A redraws one band of grid rows a frame (a scissor on the
 *   grid), cycling, so a row is at most bands − 1 frames older than the
 *   newest; stage B still reduces the whole grid and reads it back every
 *   frame. The first frame, a reset() (a cut) and a resize redraw all of it.
 *   Why (measured U2, Iris Plus 1080p High, GPU timer): with 4 × 4 taps on
 *   every row, stage A alone cost 1.66 ms p50 — its 73,728 scattered fetches
 *   of the 1080p colour and depth miss the caches — while the three draws
 *   with trivial shaders cost 0.05 ms and the pack-buffer readback ~0.
 *   2 × 2 taps and 4 bands brought the whole meter to 0.26 ms p50 (stage A
 *   0.17, of which 0.05 is the three draws' fixed cost; B1 + B 0.09).
 * - interval: the meter runs on every interval-th composer frame (a sample
 *   every other frame at 2: ~0.13 ms a frame on average against plan §6's
 *   0.1), and at once after a reset or a resize. Each band is then at most
 *   bands·interval − 1 frames old (0.13 s at 60 Hz). The AE filters over
 *   tenths of a second and more (atmosphere.js METERED_AE): its EMA should
 *   weigh a sample by the time since the previous one (U-POST hand-off).
 * - lumaMin, lumaMax: a tap's luminance is clamped here before log2, so a
 *   black pixel cannot pull the mean to −∞ and a glint or the sun adds at
 *   most +6 EV to its tap.
 * - nearFade: onboard only, view distance (m) over which a tap fades in: the
 *   Padok P26 around the eye (to 2.264 m: its nose and front wing; the same
 *   band as ultraPostfx AO_NEAR_FADE) is not the scene the camera exposes for.
 * - skyWeight: the weight of a sky tap (cleared depth) by day, at night and
 *   for the TV and heli shots, whose frames are mostly sky.
 * - regionSigma2, regionFloor: centre weighting, mix(floor, 1, exp(−|Δ|²/σ²))
 *   with Δ in frame heights from the metering centre.
 * - minWeightFraction: below this share of the maximum possible weight the
 *   sample is invalid and the exposure holds (a frame all cockpit, say).
 * - evMin, evMax: the packed EV range (16-bit fixed point, 0.0005 EV a step).
 * - ring: pixel-pack buffers in flight.
 * - skyDistance: a tap at least this far (m) counts as sky.
 */
export const METER = Object.freeze({
    width: 64,
    height: 36,
    taps: 2,
    bands: 4,
    interval: 2,
    lumaMin: 2 ** -12,
    lumaMax: 64,
    nearFade: Object.freeze([2.3, 2.6]),
    skyWeight: Object.freeze({ day: 0.4, night: 0.1, tv: 0.6 }),
    regionSigma2: 0.12,
    regionFloor: 0.35,
    minWeightFraction: 0.05,
    evMin: -16,
    evMax: 16,
    ring: 4,
    skyDistance: 1400,
});

/** Rec. 709 luma, as the grade uses. */
export const METER_LUMA = Object.freeze([0.2126, 0.7152, 0.0722]);

const EV_SPAN = METER.evMax - METER.evMin;
const EV_STEPS = 65535;

/**
 * Stage A's grid for a frame aspect: METER.width columns, rows matched to the
 * aspect (36 at 16:9), 8..64.
 *
 * @param {number} aspect width / height
 * @param {{width: number, height: number}} [out]
 * @returns {{width: number, height: number}}
 */
export function meterGridSize(aspect, out = { width: 0, height: 0 }) {
    const a = aspect > 0 && aspect < 100 ? aspect : 16 / 9;
    const rows = Math.round(METER.width / a);
    out.width = METER.width;
    out.height = rows < 8 ? 8 : rows > 64 ? 64 : rows;

    return out;
}

/**
 * @param {number} edge0
 * @param {number} edge1
 * @param {number} x
 * @returns {number}
 */
function smoothstep(edge0, edge1, x) {
    const t = (x - edge0) / (edge1 - edge0);
    const c = t < 0 ? 0 : t > 1 ? 1 : t;

    return c * c * (3 - 2 * c);
}

/**
 * The sky weight for a metering profile.
 *
 * @param {'onboard'|'chase'|'tv'} profile
 * @param {boolean} night
 * @returns {number}
 */
export function meterSkyWeight(profile, night) {
    if (profile === 'tv') {
        return METER.skyWeight.tv;
    }

    return night ? METER.skyWeight.night : METER.skyWeight.day;
}

/**
 * Centre weighting of a tap at uv (frame heights from the metering centre).
 *
 * @param {number} u
 * @param {number} v
 * @param {number} centreU
 * @param {number} centreV
 * @param {number} aspect
 * @returns {number} regionFloor … 1
 */
export function meterRegion(u, v, centreU, centreV, aspect) {
    const dx = (u - centreU) * aspect;
    const dy = v - centreV;

    return METER.regionFloor + (1 - METER.regionFloor) * Math.exp(-(dx * dx + dy * dy) / METER.regionSigma2);
}

/**
 * One tap's weight, the CPU twin of the stage A shader:
 * w = coverage(alpha) × near fade (onboard) × region(uv) × (sky ? skyWeight : 1).
 * coverage() is postfx.js's cockpit coverage (smoothstep(0.2, 0.6, alpha)).
 *
 * @param {{alpha: number, distance: number, u: number, v: number, centreU?: number, centreV?: number,
 *          aspect?: number, onboard?: boolean, profile?: 'onboard'|'chase'|'tv', night?: boolean}} tap
 * @returns {number}
 */
export function meterWeight({ alpha, distance, u, v, centreU = 0.5, centreV = 0.5, aspect = 16 / 9, onboard = false, profile = 'chase', night = false }) {
    const cover = smoothstep(0.2, 0.6, alpha);
    const near = onboard ? smoothstep(METER.nearFade[0], METER.nearFade[1], distance) : 1;
    const sky = distance >= METER.skyDistance ? meterSkyWeight(profile, night) : 1;

    return cover * near * meterRegion(u, v, centreU, centreV, aspect) * sky;
}

/**
 * A tap's metered value: log2 of its clamped luminance.
 *
 * @param {number} r Linear scene colour
 * @param {number} g
 * @param {number} b
 * @returns {number} EV
 */
export function meterTapEV(r, g, b) {
    const l = METER_LUMA[0] * r + METER_LUMA[1] * g + METER_LUMA[2] * b;
    const clamped = l > METER.lumaMin ? (l < METER.lumaMax ? l : METER.lumaMax) : METER.lumaMin;

    return Math.log2(clamped);
}

/**
 * EV as the 16-bit fixed point the GPU writes: 0 … 65535 over [evMin, evMax].
 *
 * @param {number} ev
 * @returns {number} Integer 0..65535
 */
export function packEV(ev) {
    const e = ev > METER.evMin ? (ev < METER.evMax ? ev : METER.evMax) : METER.evMin;

    return Math.round(((e - METER.evMin) / EV_SPAN) * EV_STEPS);
}

/**
 * @param {number} packed 0..65535 (high byte · 256 + low byte)
 * @returns {number} EV
 */
export function unpackEV(packed) {
    return METER.evMin + (packed / EV_STEPS) * EV_SPAN;
}

/**
 * The stage B texel as bytes: R = EV high byte, G = EV low byte,
 * B = weight fraction (0..1 → 0..255), A = frame tag (0..255).
 *
 * @param {number} ev
 * @param {number} weightFraction 0..1
 * @param {number} tag Integer, wrapped to 0..255
 * @param {Uint8Array|number[]} out Length ≥ offset + 4
 * @param {number} [offset=0]
 * @returns {Uint8Array|number[]} out
 */
export function packMeter(ev, weightFraction, tag, out, offset = 0) {
    const q = packEV(ev);
    const w = weightFraction > 0 ? (weightFraction < 1 ? weightFraction : 1) : 0;
    out[offset] = q >> 8;
    out[offset + 1] = q & 255;
    out[offset + 2] = Math.round(w * 255);
    out[offset + 3] = tag & 255;

    return out;
}

/**
 * Reads a stage B texel back.
 *
 * @param {ArrayLike<number>} bytes
 * @param {number} offset
 * @param {{ev: number, weightFrac: number, tag: number, valid: boolean}} out
 * @returns {{ev: number, weightFrac: number, tag: number, valid: boolean}} out
 */
export function unpackMeter(bytes, offset, out) {
    out.ev = unpackEV(bytes[offset] * 256 + bytes[offset + 1]);
    out.weightFrac = bytes[offset + 2] / 255;
    out.tag = bytes[offset + 3];
    out.valid = out.weightFrac >= METER.minWeightFraction;

    return out;
}

// ---------------------------------------------------------------- GPU part

/**
 * Stage A: per grid texel, METER.taps² taps over its cell of the linear HDR
 * frame, each weighted as meterWeight(). A tap reads colour, coverage and
 * depth from ONE texel (the texel centre, as postfx.js texelCentre): a
 * bilinear colour beside a nearest depth let the dark chassis at a
 * silhouette leak into taps whose depth says "world".
 * RG = (Σw·log2 L / Σw, Σw / taps²). Stage B: the whole grid to one RGBA8
 * texel, packed as packMeter (EV 16-bit, weight fraction, frame tag).
 */
const METER_VERTEX = /* glsl */ `
    varying vec2 vUv;
    void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
    }
`;

const METER_A_FRAGMENT = /* glsl */ `
    #include <packing>
    uniform sampler2D tScene;
    uniform sampler2D tDepth;
    uniform vec2 uGrid;
    uniform vec4 uCamera;
    uniform vec4 uRegion;
    varying vec2 vUv;
    const int TAPS = ${METER.taps};
    const vec3 LUMA = vec3(${METER_LUMA.map((x) => x.toFixed(4)).join(', ')});
    void main() {
        vec2 cell = floor(vUv * uGrid);
        vec2 size = vec2(textureSize(tScene, 0));
        float sumW = 0.0;
        float sumWL = 0.0;
        for (int j = 0; j < TAPS; j++) {
            for (int i = 0; i < TAPS; i++) {
                vec2 p = (floor((cell + (vec2(float(i), float(j)) + 0.5) / float(TAPS)) / uGrid * size) + 0.5) / size;
                vec4 c = textureLod(tScene, p, 0.0);
                float dist = -perspectiveDepthToViewZ(textureLod(tDepth, p, 0.0).r, uCamera.x, uCamera.y);
                float w = smoothstep(0.2, 0.6, c.a);
                w *= mix(1.0, smoothstep(${METER.nearFade[0].toFixed(4)}, ${METER.nearFade[1].toFixed(4)}, dist), uCamera.z);
                vec2 d = (p - uRegion.xy) * vec2(uRegion.z, 1.0);
                w *= mix(${METER.regionFloor.toFixed(4)}, 1.0, exp(-dot(d, d) / ${METER.regionSigma2.toFixed(4)}));
                w *= dist >= ${METER.skyDistance.toFixed(1)} ? uCamera.w : 1.0;
                float l = clamp(dot(c.rgb, LUMA), ${METER.lumaMin.toExponential(6)}, ${METER.lumaMax.toFixed(1)});
                sumW += w;
                sumWL += w * log2(l);
            }
        }
        gl_FragColor = vec4(sumW > 0.0 ? sumWL / sumW : 0.0, sumW / float(TAPS * TAPS), 0.0, 1.0);
    }
`;

/**
 * Stage B in two steps, because one fragment summing the whole grid is one
 * GPU thread doing 2,304 dependent fetches (1.9 ms on the Iris Plus, measured
 * U2): B1 sums each of REDUCE × REDUCE blocks of the grid (≤ 8 × 8 cells a
 * fragment) into a float target as (Σw·EV, Σw); B2 sums those 64 texels in
 * one fragment and packs the result.
 */
const REDUCE = 8;

const METER_B1_FRAGMENT = /* glsl */ `
    uniform sampler2D tGrid;
    uniform vec2 uGrid;
    varying vec2 vUv;
    void main() {
        ivec2 size = ivec2(uGrid);
        ivec2 block = ivec2(floor(vUv * ${REDUCE.toFixed(1)}));
        ivec2 span = (size + ${REDUCE - 1}) / ${REDUCE};
        float sumW = 0.0;
        float sumWE = 0.0;
        for (int j = 0; j < 8; j++) {
            for (int i = 0; i < 8; i++) {
                ivec2 cell = block * span + ivec2(i, j);
                if (i < span.x && j < span.y && cell.x < size.x && cell.y < size.y) {
                    vec2 t = texelFetch(tGrid, cell, 0).rg;
                    sumW += t.y;
                    sumWE += t.y * t.x;
                }
            }
        }
        gl_FragColor = vec4(sumWE, sumW, 0.0, 1.0);
    }
`;

const METER_B_FRAGMENT = /* glsl */ `
    uniform sampler2D tBlocks;
    uniform vec2 uGrid;
    uniform float uTag;
    void main() {
        float sumW = 0.0;
        float sumWE = 0.0;
        for (int j = 0; j < ${REDUCE}; j++) {
            for (int i = 0; i < ${REDUCE}; i++) {
                vec2 t = texelFetch(tBlocks, ivec2(i, j), 0).rg;
                sumWE += t.x;
                sumW += t.y;
            }
        }
        float ev = sumW > 0.0 ? sumWE / sumW : 0.0;
        float q = floor((clamp(ev, ${METER.evMin.toFixed(1)}, ${METER.evMax.toFixed(1)}) - (${METER.evMin.toFixed(1)})) / ${(METER.evMax - METER.evMin).toFixed(1)} * 65535.0 + 0.5);
        float hi = floor(q / 256.0);
        gl_FragColor = vec4(hi / 255.0, (q - hi * 256.0) / 255.0, clamp(sumW / (uGrid.x * uGrid.y), 0.0, 1.0), uTag / 255.0);
    }
`;

/**
 * The exposure meter as a composer pass (camera spec §2.2; plan §5.10):
 * needsSwap false, after GTAO and before bloom (it reads the linear HDR frame
 * and never writes it). Every METER.interval-th frame three draws (stage A
 * into one band of a METER.width × rows RG16F grid, B1 into 8 × 8 float
 * partial sums, B into one RGBA8 texel), then an asynchronous readback
 * through a ring of METER.ring pixel-pack buffers with fences:
 *
 *   - bound through renderer.setRenderTarget (three's own state binds the
 *     texel's framebuffer; no __webglFramebuffer internals);
 *   - gl.bindBuffer(PIXEL_PACK_BUFFER, pbo), readPixels(…, 0), and unbound at
 *     once (atmosphere.js averageCubeBand's readbacks must never land in a
 *     stray pack buffer);
 *   - a fence per slot, polled once a frame (WebGL 2 updates sync status only
 *     between tasks); a frame with every slot in flight is skipped; no flush,
 *     nothing ever blocks.
 *
 * poll() returns the newest finished sample {ev, weightFrac, tag, valid}
 * (valid is false under METER.minWeightFraction: hold the exposure), or null
 * when nothing finished since the last poll. Allocation-free per frame.
 *
 * @param {{renderer: THREE.WebGLRenderer}} options
 * @returns {Pass} The pass, with setView, poll, reset, dispose
 */
export function createExposureMeter({ renderer }) {
    return new ExposureMeterPass(renderer);
}

class ExposureMeterPass extends Pass {
    /** @param {THREE.WebGLRenderer} renderer */
    constructor(renderer) {
        super();
        this.name = 'exposure-meter';
        this.needsSwap = false;
        this.renderer = renderer;
        const grid = meterGridSize(16 / 9);
        this.grid = new THREE.WebGLRenderTarget(grid.width, grid.height, {
            type: THREE.HalfFloatType,
            format: THREE.RGFormat,
            depthBuffer: false,
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            generateMipmaps: false,
        });
        this.grid.texture.name = 'padok-meter-grid';
        this.texel = new THREE.WebGLRenderTarget(1, 1, {
            type: THREE.UnsignedByteType,
            depthBuffer: false,
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            generateMipmaps: false,
        });
        this.texel.texture.name = 'padok-meter-texel';
        // B1's partial sums: 64 float texels (1 KB).
        this.blocks = new THREE.WebGLRenderTarget(REDUCE, REDUCE, {
            type: THREE.FloatType,
            depthBuffer: false,
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            generateMipmaps: false,
        });
        this.blocks.texture.name = 'padok-meter-blocks';
        this.stageA = new THREE.ShaderMaterial({
            name: 'PadokMeterA',
            uniforms: {
                tScene: { value: null },
                tDepth: { value: null },
                uGrid: { value: new THREE.Vector2(grid.width, grid.height) },
                uCamera: { value: new THREE.Vector4(0.1, 1000, 0, METER.skyWeight.day) },
                uRegion: { value: new THREE.Vector4(0.5, 0.5, 16 / 9, 0) },
            },
            vertexShader: METER_VERTEX,
            fragmentShader: METER_A_FRAGMENT,
            depthTest: false,
            depthWrite: false,
            toneMapped: false,
        });
        this.stageB1 = new THREE.ShaderMaterial({
            name: 'PadokMeterB1',
            uniforms: {
                tGrid: { value: this.grid.texture },
                uGrid: { value: new THREE.Vector2(grid.width, grid.height) },
            },
            vertexShader: METER_VERTEX,
            fragmentShader: METER_B1_FRAGMENT,
            depthTest: false,
            depthWrite: false,
            toneMapped: false,
        });
        this.stageB = new THREE.ShaderMaterial({
            name: 'PadokMeterB',
            uniforms: {
                tBlocks: { value: this.blocks.texture },
                uGrid: { value: new THREE.Vector2(grid.width, grid.height) },
                uTag: { value: 0 },
            },
            vertexShader: METER_VERTEX,
            fragmentShader: METER_B_FRAGMENT,
            depthTest: false,
            depthWrite: false,
            toneMapped: false,
        });
        this.quad = new FullScreenQuad(null);
        // The readback ring: one pack buffer, fence, frame tag and submission order per slot.
        this.slots = [];
        this.next = 0;
        this.tag = 0;
        this.submitted = 0;
        this.bytes = new Uint8Array(4);
        this.sample = { ev: 0, weightFrac: 0, tag: 0, valid: false };
        this.skipped = 0;
        // METER.bands: the band stage A redraws next; all of it while fullRedraw.
        this.band = 0;
        this.fullRedraw = true;
        // METER.interval: composer frames since the meter last ran.
        this.wait = 0;
        this.active = true;
        this.disposed = false;
    }

    /**
     * What this frame meters for (per frame, allocation-free).
     *
     * @param {{camera: THREE.PerspectiveCamera, onboard?: boolean, profile?: 'onboard'|'chase'|'tv',
     *          night?: boolean, centreU?: number, centreV?: number, depthTexture?: THREE.Texture|null}} view
     *        centreU/V: the metering centre (the heading onboard, the car in
     *        chase, the frame centre on TV); depthTexture: the scene target's
     */
    setView(view) {
        const u = this.stageA.uniforms;
        const camera = view.camera;
        const c = u.uCamera.value;
        c.x = camera.near;
        c.y = camera.far;
        c.z = view.onboard === true ? 1 : 0;
        c.w = meterSkyWeight(view.profile ?? 'chase', view.night === true);
        const region = u.uRegion.value;
        region.x = view.centreU >= -1 && view.centreU <= 2 ? view.centreU : 0.5;
        region.y = view.centreV >= -1 && view.centreV <= 2 ? view.centreV : 0.5;
        region.z = camera.aspect > 0 ? camera.aspect : 16 / 9;
        if (view.depthTexture !== undefined) {
            u.tDepth.value = view.depthTexture;
        }
    }

    /**
     * @param {number} width Physical pixels
     * @param {number} height
     */
    setSize(width, height) {
        const grid = meterGridSize(width / Math.max(height, 1));
        if (grid.height !== this.grid.height) {
            this.grid.setSize(grid.width, grid.height);
            this.fullRedraw = true;
            this.stageA.uniforms.uGrid.value.set(grid.width, grid.height);
            this.stageB1.uniforms.uGrid.value.set(grid.width, grid.height);
            this.stageB.uniforms.uGrid.value.set(grid.width, grid.height);
        }
    }

    render(renderer, writeBuffer, readBuffer) {
        if (this.disposed || !this.active || this.stageA.uniforms.tDepth.value === null) {
            return;
        }
        this.wait = this.wait + 1 < METER.interval ? this.wait + 1 : 0;
        if (this.wait !== 0 && !this.fullRedraw) {
            return;
        }
        this.wait = 0;
        const previous = renderer.getRenderTarget();
        this.stageA.uniforms.tScene.value = readBuffer.texture;
        this.#bandScissor();
        renderer.setRenderTarget(this.grid);
        this.quad.material = this.stageA;
        this.quad.render(renderer);
        this.grid.scissorTest = false;
        renderer.setRenderTarget(this.blocks);
        this.quad.material = this.stageB1;
        this.quad.render(renderer);
        this.tag = (this.tag + 1) & 255;
        this.stageB.uniforms.uTag.value = this.tag;
        renderer.setRenderTarget(this.texel);
        this.quad.material = this.stageB;
        this.quad.render(renderer);
        this.#readBack(renderer);
        renderer.setRenderTarget(previous);
    }

    /**
     * Stage A's scissor for this frame (METER.bands): the whole grid on the
     * first frame, after a reset or a resize, else the next band of rows.
     * three applies a target's own scissor when it binds it.
     */
    #bandScissor() {
        const grid = this.grid;
        if (this.fullRedraw) {
            this.fullRedraw = false;
            this.band = 0;
            grid.scissorTest = false;
            return;
        }
        const rows = grid.height;
        const per = Math.ceil(rows / METER.bands);
        const y = this.band * per;
        this.band = this.band + 1 < METER.bands ? this.band + 1 : 0;
        grid.scissor.x = 0;
        grid.scissor.y = y;
        grid.scissor.z = grid.width;
        grid.scissor.w = y < rows ? Math.min(per, rows - y) : 0;
        grid.scissorTest = true;
    }

    /**
     * Queues this frame's texel into a free pack buffer. The texel's
     * framebuffer is bound: render() just drew it through setRenderTarget.
     *
     * @param {THREE.WebGLRenderer} renderer
     */
    #readBack(renderer) {
        const gl = renderer.getContext();
        if (typeof gl.fenceSync !== 'function') {
            return;
        }
        let slot = null;
        for (let k = 0; k < METER.ring; k++) {
            const index = (this.next + k) % METER.ring;
            const candidate = this.slots[index];
            if (candidate === undefined || candidate.sync === null) {
                slot = this.#slot(gl, index);
                this.next = (index + 1) % METER.ring;
                break;
            }
        }
        if (slot === null) {
            this.skipped++;
            return;
        }
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buffer);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        slot.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        slot.tag = this.tag;
        this.submitted++;
        slot.order = this.submitted;
    }

    /**
     * @param {WebGL2RenderingContext} gl
     * @param {number} index
     * @returns {{buffer: WebGLBuffer, sync: WebGLSync|null, tag: number, order: number}}
     */
    #slot(gl, index) {
        let slot = this.slots[index];
        if (slot === undefined) {
            const buffer = gl.createBuffer();
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
            gl.bufferData(gl.PIXEL_PACK_BUFFER, 4, gl.STREAM_READ);
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
            slot = { buffer, sync: null, tag: 0, order: 0 };
            this.slots[index] = slot;
        }
        return slot;
    }

    /**
     * The newest finished sample since the last poll, or null. Call once a
     * frame (sync status only changes between tasks). Older finished samples
     * are released unread.
     *
     * @returns {{ev: number, weightFrac: number, tag: number, valid: boolean}|null}
     */
    poll() {
        const gl = this.renderer.getContext();
        let newest = null;
        let newestOrder = -1;
        for (let k = 0; k < this.slots.length; k++) {
            const slot = this.slots[k];
            if (slot === undefined || slot.sync === null) {
                continue;
            }
            if (gl.getSyncParameter(slot.sync, gl.SYNC_STATUS) !== gl.SIGNALED) {
                continue;
            }
            gl.deleteSync(slot.sync);
            slot.sync = null;
            if (slot.order > newestOrder) {
                gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buffer);
                gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.bytes);
                gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
                newestOrder = slot.order;
                newest = unpackMeter(this.bytes, 0, this.sample);
            }
        }
        return newest;
    }

    /**
     * Starts both programs' links (renderer.compile into a render target, as
     * they draw), for Game.#warmup's awaited set. Once per meter.
     *
     * @param {THREE.WebGLRenderer} renderer
     * @returns {Set<THREE.Material>}
     */
    compilePrograms(renderer) {
        const group = new THREE.Group();
        const geometry = new THREE.PlaneGeometry(2, 2);
        group.add(new THREE.Mesh(geometry, this.stageA), new THREE.Mesh(geometry, this.stageB1), new THREE.Mesh(geometry, this.stageB));
        const previous = renderer.getRenderTarget();
        try {
            renderer.setRenderTarget(this.texel);
            renderer.compile(group, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1));
        } finally {
            renderer.setRenderTarget(previous);
            geometry.dispose();
        }

        return new Set([this.stageA, this.stageB1, this.stageB]);
    }

    /** Drops every sample in flight and redraws the whole grid next (a cut, a composer rebuild). */
    reset() {
        this.fullRedraw = true;
        const gl = this.renderer.getContext();
        for (const slot of this.slots) {
            if (slot !== undefined && slot.sync !== null) {
                gl.deleteSync(slot.sync);
                slot.sync = null;
            }
        }
    }

    dispose() {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.reset();
        const gl = this.renderer.getContext();
        for (const slot of this.slots) {
            if (slot !== undefined) {
                gl.deleteBuffer(slot.buffer);
            }
        }
        this.slots.length = 0;
        this.grid.dispose();
        this.blocks.dispose();
        this.texel.dispose();
        this.stageA.dispose();
        this.stageB1.dispose();
        this.stageB.dispose();
        this.quad.material = null;
    }
}
