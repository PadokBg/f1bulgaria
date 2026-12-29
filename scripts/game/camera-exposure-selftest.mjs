/**
 * The camera's exposure meter (cameraExposure.js, camera-and-lens spec §2.2,
 * ultra plan v2 §5.10): the grid, the tap weights (coverage, near fade,
 * centre weighting, sky), the tap value, the 16-bit EV packing and the
 * 4-byte readback format; with the GPU meter, the pixel-pack ring: every
 * readPixels goes into a bound pack buffer, the buffer is unbound at once, a
 * frame with every slot busy is skipped, results come back in order.
 *
 *   node scripts/game/camera-exposure-selftest.mjs [--gpu | --no-gpu]
 *
 * The readback ring runs against a recording WebGL 2 stub; the two GPU
 * stages run in headless Chromium/SwiftShader against the CPU reference
 * (meterWeight, meterTapEV) on synthetic frames.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import * as exposure from '../../resources/js/game/cameraExposure.js';
import { runGpuHarness } from './lib/gpu-harness.mjs';

const {
    METER,
    createExposureMeter,
    METER_LUMA,
    meterGridSize,
    meterRegion,
    meterSkyWeight,
    meterTapEV,
    meterWeight,
    packEV,
    packMeter,
    unpackEV,
    unpackMeter,
} = exposure;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

let checks = 0;
async function check(name, test) {
    await test();
    checks++;
    console.log(`OK ${name}`);
}

await check('METER holds the plan §5.10 constants (taps 2 × 2 and 4 bands: the measured U2 budget trade, cameraExposure.js)', () => {
    assert.equal(METER.width, 64);
    assert.equal(METER.height, 36);
    assert.equal(METER.taps, 2);
    assert.equal(METER.bands, 4);
    assert.equal(METER.interval, 2);
    assert.equal(METER.lumaMin, 2 ** -12);
    assert.equal(METER.lumaMax, 64);
    assert.deepEqual([...METER.nearFade], [2.3, 2.6]);
    assert.deepEqual({ ...METER.skyWeight }, { day: 0.4, night: 0.1, tv: 0.6 });
    assert.equal(METER.regionSigma2, 0.12);
    assert.equal(METER.regionFloor, 0.35);
    assert.equal(METER.minWeightFraction, 0.05);
    assert.deepEqual([METER.evMin, METER.evMax], [-16, 16]);
    assert.ok(METER.ring >= 3 && METER.ring <= 4);
    assert.deepEqual([...METER_LUMA], [0.2126, 0.7152, 0.0722], 'the grade\'s luma');
});

await check('Grid rows follow the aspect: 64×36 at 16:9, clamped 8..64', () => {
    assert.deepEqual(meterGridSize(16 / 9), { width: 64, height: 36 });
    assert.deepEqual(meterGridSize(21 / 9), { width: 64, height: 27 });
    assert.deepEqual(meterGridSize(4 / 3), { width: 64, height: 48 });
    assert.deepEqual(meterGridSize(0.5), { width: 64, height: 64 });
    assert.deepEqual(meterGridSize(20), { width: 64, height: 8 });
    assert.deepEqual(meterGridSize(NaN), { width: 64, height: 36 });
});

await check('Tap weights: cockpit coverage, the onboard near fade, centre weighting to the floor, the sky by profile', () => {
    const base = { alpha: 1, distance: 30, u: 0.5, v: 0.5 };
    assert.equal(meterWeight(base), 1, 'a world tap at the centre');
    assert.equal(meterWeight({ ...base, alpha: 0 }), 0, 'a camera-space cockpit layer is never metered');
    assert.equal(meterWeight({ ...base, alpha: 0.2 }), 0);
    assert.ok(meterWeight({ ...base, alpha: 0.4 }) > 0 && meterWeight({ ...base, alpha: 0.4 }) < 1);
    // Additive layers and rigid sparks (a > 1) count as world.
    assert.equal(meterWeight({ ...base, alpha: 65 }), 1);
    // Near fade: onboard only.
    assert.equal(meterWeight({ ...base, distance: 1.0, onboard: true }), 0);
    assert.equal(meterWeight({ ...base, distance: 1.0, onboard: false }), 1);
    assert.equal(meterWeight({ ...base, distance: 2.6, onboard: true }), 1);
    // Centre weighting: 1 at the centre, the floor in a far corner.
    assert.equal(meterRegion(0.5, 0.5, 0.5, 0.5, 16 / 9), 1);
    assert.ok(Math.abs(meterRegion(0, 0, 0.5, 0.5, 16 / 9) - METER.regionFloor) < 1e-3);
    assert.ok(meterRegion(0.3, 0.5, 0.5, 0.5, 16 / 9) > meterRegion(0.1, 0.5, 0.5, 0.5, 16 / 9));
    // The metering centre moves (the heading onboard, the car in chase).
    assert.equal(meterWeight({ ...base, u: 0.7, v: 0.4, centreU: 0.7, centreV: 0.4 }), 1);
    // Sky: day 0.4, night 0.1, TV 0.6.
    const sky = { ...base, distance: 5000 };
    assert.equal(meterWeight({ ...sky, profile: 'onboard', onboard: true }), 0.4);
    assert.equal(meterWeight({ ...sky, profile: 'chase', night: true }), 0.1);
    assert.equal(meterWeight({ ...sky, profile: 'tv', night: true }), 0.6);
    assert.equal(meterSkyWeight('tv', false), 0.6);
});

await check('Tap value: log2 of the clamped luminance; black and glints are bounded', () => {
    assert.equal(meterTapEV(0, 0, 0), -12);
    assert.equal(meterTapEV(1e6, 1e6, 1e6), 6);
    assert.ok(Math.abs(meterTapEV(0.18, 0.18, 0.18) - Math.log2(0.18)) < 1e-12);
    assert.ok(Math.abs(meterTapEV(1, 0, 0) - Math.log2(0.2126)) < 1e-12);
});

await check('EV packing: 16-bit over [−16, 16], 0.0005 EV a step, monotonic, clamped', () => {
    const step = 32 / 65535;
    let worst = 0;
    let previous = -1;
    for (let ev = -16; ev <= 16; ev += 0.01234) {
        const q = packEV(ev);
        assert.ok(Number.isInteger(q) && q >= 0 && q <= 65535);
        assert.ok(q >= previous);
        previous = q;
        worst = Math.max(worst, Math.abs(unpackEV(q) - ev));
    }
    assert.ok(worst <= step / 2 + 1e-12, `round trip ${worst}`);
    assert.ok(step < 0.0005);
    assert.equal(packEV(-40), 0);
    assert.equal(packEV(40), 65535);
    assert.equal(unpackEV(0), -16);
    assert.equal(unpackEV(65535), 16);
});

await check('Readback bytes: EV high/low, weight fraction, tag; invalid below 5 % weight', () => {
    const bytes = new Uint8Array(8);
    packMeter(-2.5, 0.42, 300, bytes, 4);
    assert.equal(bytes[7], 300 & 255, 'tag wraps');
    const out = { ev: 0, weightFrac: 0, tag: 0, valid: false };
    unpackMeter(bytes, 4, out);
    assert.ok(Math.abs(out.ev + 2.5) < 32 / 65535);
    assert.ok(Math.abs(out.weightFrac - 0.42) < 0.5 / 255 + 1e-12);
    assert.equal(out.tag, 44);
    assert.equal(out.valid, true);
    packMeter(3, 0.04, 1, bytes, 0);
    unpackMeter(bytes, 0, out);
    assert.equal(out.valid, false, 'under 5 % weight holds the exposure');
    packMeter(3, 0.06, 1, bytes, 0);
    unpackMeter(bytes, 0, out);
    assert.equal(out.valid, true);
});

await check('Purity of the pure part: no GPU work at import (Node imports it)', () => {
    const source = readFileSync(resolve(ROOT, 'resources/js/game/cameraExposure.js'), 'utf8');
    assert.doesNotMatch(source, /\b(window|document)\./);
    // Top level: declarations only (the GPU meter is built by createExposureMeter).
    assert.doesNotMatch(source.replace(/\/\*[\s\S]*?\*\//g, ''), /^new |^[a-z]\w*\(/m);
    // Game loads it lazily: no static import from Game.js.
    const game = readFileSync(resolve(ROOT, 'resources/js/game/Game.js'), 'utf8');
    assert.doesNotMatch(game, /from '\.\/cameraExposure\.js'/);
});

/**
 * A WebGL 2 stub that records pack-buffer bindings, readPixels, fences and
 * buffer reads; fences signal when the test says so.
 */
function glStub() {
    const log = [];
    let packBuffer = null;
    let serial = 0;
    const gl = {
        PIXEL_PACK_BUFFER: 0x88eb,
        STREAM_READ: 0x88e1,
        RGBA: 0x1908,
        UNSIGNED_BYTE: 0x1401,
        SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
        SYNC_STATUS: 0x9114,
        SIGNALED: 0x9119,
        UNSIGNALED: 0x9118,
        log,
        buffers: new Set(),
        syncs: new Set(),
        value: new Uint8Array([100, 200, 128, 7]),
        createBuffer() {
            const buffer = { id: ++serial, deleted: false };
            this.buffers.add(buffer);
            return buffer;
        },
        deleteBuffer(buffer) {
            buffer.deleted = true;
            this.buffers.delete(buffer);
        },
        bindBuffer(target, buffer) {
            assert.equal(target, this.PIXEL_PACK_BUFFER);
            packBuffer = buffer;
            log.push(['bind', buffer?.id ?? null]);
        },
        bufferData(target, size, usage) {
            assert.ok(packBuffer !== null && size === 4 && usage === this.STREAM_READ);
        },
        readPixels(x, y, w, h, format, type, offset) {
            log.push(['readPixels', packBuffer?.id ?? null, offset]);
            assert.ok(packBuffer !== null, 'readPixels without a bound pack buffer would read into client memory');
            assert.deepEqual([x, y, w, h, format, type, offset], [0, 0, 1, 1, this.RGBA, this.UNSIGNED_BYTE, 0]);
        },
        fenceSync() {
            const sync = { signalled: false, id: ++serial };
            this.syncs.add(sync);
            log.push(['fence', sync.id]);
            return sync;
        },
        getSyncParameter(sync, pname) {
            assert.equal(pname, this.SYNC_STATUS);
            return sync.signalled ? this.SIGNALED : this.UNSIGNALED;
        },
        deleteSync(sync) {
            this.syncs.delete(sync);
        },
        getBufferSubData(target, offset, out) {
            assert.ok(packBuffer !== null);
            out.set(this.value);
            log.push(['getBufferSubData', packBuffer.id]);
        },
        packBound: () => packBuffer,
    };
    return gl;
}

function rendererStub(gl) {
    let current = null;
    return {
        draws: [],
        getContext: () => gl,
        getRenderTarget: () => current,
        setRenderTarget(target) {
            current = target;
        },
        render(mesh) {
            this.draws.push([mesh.material.name, current?.texture?.name ?? 'canvas']);
        },
    };
}

await check('The meter pass: needsSwap false, three draws a frame into its own grid, partial sums and texel, rows follow the aspect, nothing without a depth texture', () => {
    const gl = glStub();
    const renderer = rendererStub(gl);
    const meter = createExposureMeter({ renderer });
    assert.equal(meter.needsSwap, false);
    const read = new THREE.WebGLRenderTarget(64, 36);
    meter.render(renderer, null, read);
    assert.equal(renderer.draws.length, 0, 'no depth bound yet: nothing drawn');
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.045, 2500);
    meter.setView({ camera, onboard: true, profile: 'onboard', night: false, centreU: 0.52, centreV: 0.47, depthTexture: new THREE.DepthTexture(8, 8) });
    const u = meter.stageA.uniforms;
    assert.deepEqual(u.uCamera.value.toArray(), [0.045, 2500, 1, 0.4]);
    assert.deepEqual(u.uRegion.value.toArray().slice(0, 3), [0.52, 0.47, 16 / 9]);
    meter.render(renderer, null, read);
    assert.deepEqual(renderer.draws, [['PadokMeterA', 'padok-meter-grid'], ['PadokMeterB1', 'padok-meter-blocks'], ['PadokMeterB', 'padok-meter-texel']]);
    assert.equal(u.tScene.value, read.texture);
    assert.equal(renderer.getRenderTarget(), null, 'the previous target is restored');
    meter.setSize(2560, 1080);
    assert.deepEqual([meter.grid.width, meter.grid.height], [64, 27]);
    meter.setView({ camera, profile: 'tv', night: true });
    assert.equal(u.uCamera.value.z, 0, 'no near fade off board');
    assert.equal(u.uCamera.value.w, METER.skyWeight.tv);
    meter.dispose();
});

await check('The meter runs every METER.interval-th frame; stage A redraws one band of rows (scissor), the whole grid on the first frame, after reset() and after a resize, at once; stage B always reduces the whole grid', () => {
    const gl = glStub();
    const renderer = rendererStub(gl);
    const scissors = [];
    const draw = renderer.render.bind(renderer);
    renderer.render = (mesh, camera) => {
        const target = renderer.getRenderTarget();
        if (mesh.material.name === 'PadokMeterA') {
            scissors.push(target.scissorTest ? [target.scissor.y, target.scissor.w] : 'all');
        } else {
            assert.equal(target.scissorTest, false, `${mesh.material.name} reduces the whole grid`);
        }
        draw(mesh, camera);
    };
    const meter = createExposureMeter({ renderer });
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.045, 2500);
    meter.setView({ camera, depthTexture: new THREE.DepthTexture(8, 8) });
    const read = new THREE.WebGLRenderTarget(64, 36);
    const frames = (n) => {
        for (let i = 0; i < n; i++) {
            const before = renderer.draws.length;
            meter.render(renderer, null, read);
            assert.equal(meter.grid.scissorTest, false, 'the grid scissor is off between frames');
            if (renderer.draws.length === before) {
                scissors.push('-');
            }
        }
    };
    frames(11);
    assert.equal(METER.interval, 2);
    assert.deepEqual(scissors, ['all', '-', [0, 9], '-', [9, 9], '-', [18, 9], '-', [27, 9], '-', [0, 9]], 'every other frame, one band at a time');
    scissors.length = 0;
    meter.reset();
    frames(3);
    assert.deepEqual(scissors, ['all', '-', [0, 9]], 'a reset (cut) redraws the whole grid at once');
    scissors.length = 0;
    meter.setSize(2560, 1080);
    frames(9);
    // 27 rows at 21:9: bands of 7, the last one 6.
    assert.deepEqual(scissors, ['all', '-', [0, 7], '-', [7, 7], '-', [14, 7], '-', [21, 6]], 'a resize redraws it whole at once, then bands of ceil(rows / 4)');
    meter.dispose();
});

await check('Readback ring: every readPixels goes into a bound pack buffer, unbound at once; a frame with every slot in flight is skipped; poll returns the newest finished sample and never blocks', () => {
    const gl = glStub();
    const renderer = rendererStub(gl);
    const meter = createExposureMeter({ renderer });
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.045, 2500);
    meter.setView({ camera, depthTexture: new THREE.DepthTexture(8, 8) });
    const read = new THREE.WebGLRenderTarget(64, 36);
    // The meter runs every METER.interval-th composer frame: interval renders per meter frame.
    for (let frame = 0; frame < (METER.ring + 2) * METER.interval; frame++) {
        meter.render(renderer, null, read);
    }
    const reads = gl.log.filter((entry) => entry[0] === 'readPixels');
    assert.equal(reads.length, METER.ring, 'one readback per slot; the rest skipped');
    assert.equal(meter.skipped, 2);
    for (let i = 0; i < gl.log.length; i++) {
        if (gl.log[i][0] === 'readPixels') {
            assert.ok(gl.log[i][1] !== null, 'bound');
            assert.deepEqual(gl.log[i + 1], ['bind', null], 'unbound right after');
        }
    }
    assert.equal(gl.packBound(), null, 'no pack buffer left bound');
    assert.equal(meter.poll(), null, 'nothing finished: null, no wait');
    // Slots 1 and 3 finish: the newer one (the 3rd submission) is returned; both slots are free again.
    const syncs = [...gl.syncs];
    syncs[0].signalled = true;
    syncs[2].signalled = true;
    const sample = meter.poll();
    assert.ok(sample !== null);
    assert.equal(gl.log.filter((entry) => entry[0] === 'getBufferSubData').length, 2);
    assert.ok(Math.abs(sample.ev - exposure.unpackEV(100 * 256 + 200)) < 1e-12);
    assert.ok(Math.abs(sample.weightFrac - 128 / 255) < 1e-12);
    assert.equal(sample.tag, 7);
    assert.equal(sample.valid, true);
    assert.equal(gl.packBound(), null);
    assert.equal(gl.syncs.size, METER.ring - 2);
    // Two free slots: the next frames read back again.
    for (let frame = 0; frame < 3 * METER.interval; frame++) {
        meter.render(renderer, null, read);
    }
    assert.equal(gl.log.filter((entry) => entry[0] === 'readPixels').length, METER.ring + 2);
    assert.equal(meter.skipped, 3);
    // Under 5 % weight: invalid.
    gl.value = new Uint8Array([100, 200, 10, 8]);
    for (const sync of gl.syncs) sync.signalled = true;
    assert.equal(meter.poll().valid, false);
    // reset drops what is in flight; dispose frees every buffer.
    meter.render(renderer, null, read);
    meter.reset();
    assert.equal(gl.syncs.size, 0);
    meter.dispose();
    assert.equal(gl.buffers.size, 0);
});

/** The GPU stages against the CPU reference, on synthetic frames. */
const GPU_MODULE = `
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { record, fail, finish } from '/padok-harness.js';
import { METER, createExposureMeter, meterTapEV, meterWeight, unpackMeter } from '/game/cameraExposure.js';

try {
    const W = 256;
    const H = 144;
    const NEAR = 0.045;
    const FAR = 2500;
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false });
    renderer.setSize(W, H, false);
    const scene = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(W, H) });
    const painter = new THREE.ShaderMaterial({
        uniforms: { uNear: { value: NEAR }, uFar: { value: FAR } },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
        depthTest: true,
        depthFunc: THREE.AlwaysDepth,
        depthWrite: true,
    });
    const quad = new FullScreenQuad(painter);
    // body sets col, alpha, dist (m; >= FAR = sky); jsBody mirrors it for the CPU reference.
    const paint = (body) => {
        painter.fragmentShader = \`
            #include <packing>
            uniform float uNear;
            uniform float uFar;
            varying vec2 vUv;
            void main() {
                vec2 p = vUv;
                vec3 col = vec3(0.18);
                float alpha = 1.0;
                float dist = 30.0;
                \${body}
                gl_FragColor = vec4(col, alpha);
                gl_FragDepth = dist >= uFar ? 1.0 : viewZToPerspectiveDepth(-dist, uNear, uFar);
            }
        \`;
        painter.needsUpdate = true;
        renderer.setRenderTarget(scene);
        renderer.setClearColor(0x000000, 0);
        renderer.clear(true, true, true);
        quad.render(renderer);
    };
    const camera = new THREE.PerspectiveCamera(60, W / H, NEAR, FAR);
    const meter = createExposureMeter({ renderer });
    meter.setSize(W, H);
    const measure = (view) => {
        meter.setView({ camera, depthTexture: scene.depthTexture, ...view });
        // A new test frame: the whole grid (in play one band a frame; its check is on the stub).
        meter.reset();
        meter.render(renderer, null, scene);
        const bytes = new Uint8Array(4);
        renderer.readRenderTargetPixels(meter.texel, 0, 0, 1, 1, bytes);
        return unpackMeter(bytes, 0, { ev: 0, weightFrac: 0, tag: 0, valid: false });
    };
    // CPU reference over the same tap grid.
    const reference = (sample, view) => {
        let sw = 0;
        let swl = 0;
        const rows = meter.grid.height;
        for (let cy = 0; cy < rows; cy++) {
            for (let cx = 0; cx < METER.width; cx++) {
                for (let j = 0; j < METER.taps; j++) {
                    for (let i = 0; i < METER.taps; i++) {
                        // The shader's tap: the texel centre of the source it falls in.
                        const u = (Math.floor(((cx + (i + 0.5) / METER.taps) / METER.width) * W) + 0.5) / W;
                        const v = (Math.floor(((cy + (j + 0.5) / METER.taps) / rows) * H) + 0.5) / H;
                        const { col, alpha, dist } = sample(u, v);
                        const w = meterWeight({ alpha, distance: dist, u, v, centreU: view.centreU ?? 0.5, centreV: view.centreV ?? 0.5, aspect: W / H, onboard: view.onboard === true, profile: view.profile ?? 'chase', night: view.night === true });
                        sw += w;
                        swl += w * meterTapEV(col[0], col[1], col[2]);
                    }
                }
            }
        }
        return { ev: swl / sw, weightFrac: sw / (METER.width * rows * METER.taps * METER.taps) };
    };
    const tolerance = 32 / 65535 + 2e-3;

    paint('');
    const grey = measure({});
    // The weight fraction is of the most a frame can give (1 per tap); the
    // centre weighting keeps a full world frame near half of that.
    const greyCpu = reference(() => ({ col: [0.18, 0.18, 0.18], alpha: 1, dist: 30 }), {});
    record('a flat 0.18 grey frame meters log2(0.18) (±0.002 EV) at the reference weight', Math.abs(grey.ev - Math.log2(0.18)) < tolerance
        && Math.abs(grey.weightFrac - greyCpu.weightFrac) <= 1 / 255 + 1e-6 && grey.valid, JSON.stringify({ grey, cpu: greyCpu }));

    // A cockpit layer (alpha 0) painted 100× brighter over a third of the frame moves nothing.
    paint('if (p.x < 0.33) { col = vec3(18.0); alpha = 0.0; }');
    const cockpit = measure({});
    record('cockpit-alpha pixels 100× brighter move the meter by < 0.01 EV', Math.abs(cockpit.ev - grey.ev) < 0.01, JSON.stringify(cockpit));

    // The chassis (0.9 m) onboard: faded out; off board it counts.
    paint('if (p.y < 0.3) { col = vec3(0.01); dist = 0.9; }');
    const near = measure({ onboard: true });
    const nearChase = measure({ onboard: false });
    record('near depth is ignored onboard only', Math.abs(near.ev - grey.ev) < 0.01 && nearChase.ev < grey.ev - 0.5, JSON.stringify({ near: near.ev, chase: nearChase.ev }));

    // A mixed frame against the CPU reference: sky (weighted), a bright
    // patch off-centre, a dark road, a glint (clamped at +6 EV).
    const body = 'if (p.y > 0.6) { col = vec3(1.2, 1.4, 1.8); dist = 3000.0; } if (p.y < 0.4) { col = vec3(0.04 + 0.1 * p.x); dist = 8.0; } if (abs(p.x - 0.7) < 0.05 && abs(p.y - 0.5) < 0.05) { col = vec3(5000.0); }';
    const sampleJs = (u, v) => {
        let col = [0.18, 0.18, 0.18];
        let dist = 30;
        if (v > 0.6) { col = [1.2, 1.4, 1.8]; dist = 3000; }
        if (v < 0.4) { col = [0.04 + 0.1 * u, 0.04 + 0.1 * u, 0.04 + 0.1 * u]; dist = 8; }
        if (Math.abs(u - 0.7) < 0.05 && Math.abs(v - 0.5) < 0.05) { col = [5000, 5000, 5000]; }
        return { col, alpha: 1, dist };
    };
    paint(body);
    for (const view of [{ profile: 'chase' }, { profile: 'tv' }, { profile: 'onboard', onboard: true, centreU: 0.6, centreV: 0.45 }, { profile: 'chase', night: true }]) {
        const gpu = measure(view);
        const cpu = reference(sampleJs, view);
        record('the GPU meter matches the CPU reference (' + JSON.stringify(view) + ') within 0.02 EV and 1/255 weight',
            Math.abs(gpu.ev - cpu.ev) < 0.02 && Math.abs(gpu.weightFrac - cpu.weightFrac) <= 1 / 255 + 1e-6, JSON.stringify({ gpu, cpu }));
    }
    const programs = renderer.info.programs ?? [];
    record('every meter program linked', programs.every((program) => !program.diagnostics || program.diagnostics.runnable !== false));
    meter.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

// PADOK_GPU_TIMEOUT_S (seconds) raises the harness's 180 s on a loaded machine.
const gpuTimeoutS = Number(process.env.PADOK_GPU_TIMEOUT_S);
const gpu = await runGpuHarness({ name: 'camera-exposure', module: GPU_MODULE, minChecks: 8, timeoutMs: Number.isFinite(gpuTimeoutS) && gpuTimeoutS > 0 ? gpuTimeoutS * 1000 : undefined });
console.log(`camera-exposure-selftest: ${checks} checks passed${gpu.skipped ? '' : ` + ${gpu.passed} on the GPU (SwiftShader)`}`);
