/**
 * PadokComposer (padokComposer.js; camera-and-lens spec §1.3, ultra plan v2
 * U-POST step 6): Ultra's three rotating targets.
 *
 *   node scripts/game/padok-composer-selftest.mjs [--gpu | --no-gpu]
 *
 * CPU: over Game's Ultra chain (RenderPass, GTAO, bloom, grade, lens ghosts,
 * Output) only RenderPass ever writes the scene target; each frame starts and
 * ends with read = scene, write = A; installPadokComposer turns Game's
 * existing composer into one in place (sizes, passes, disposal); with a
 * WEBGL_multisampled_render_to_texture context the real grade pass draws its
 * onboard variant on Ultra (the old two-target chain fell back to chase).
 * GPU (SwiftShader): the Ultra chain through PadokComposer is bit-identical to
 * the old two-target chain with blur off.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass } from 'three/addons/postprocessing/Pass.js';

import { PadokComposer, installPadokComposer } from '../../resources/js/game/padokComposer.js';
import { bindGradeInputs, createGradePass, updateGradeView } from '../../resources/js/game/postfx.js';
import { runGpuHarness } from './lib/gpu-harness.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

let checks = 0;
async function check(name, test) {
    await test();
    checks++;
    console.log(`OK ${name}`);
}

/** A pass that records what it reads and where it draws. */
class RecordingPass extends Pass {
    constructor(name, log, { swap, drawsInto }) {
        super();
        this.name = name;
        this.log = log;
        this.needsSwap = swap;
        this.drawsInto = drawsInto;
    }

    render(renderer, writeBuffer, readBuffer) {
        const target = this.renderToScreen ? null : this.drawsInto === 'read' ? readBuffer : writeBuffer;
        this.log.push({ pass: this.name, reads: readBuffer, draws: target });
    }
}

/** Game's Ultra chain as recording passes: RenderPass draws into readBuffer, bloom and the ghosts add into it. */
function ultraChain(log) {
    return [
        new RecordingPass('render', log, { swap: false, drawsInto: 'read' }),
        new RecordingPass('gtao', log, { swap: true, drawsInto: 'write' }),
        new RecordingPass('bloom', log, { swap: false, drawsInto: 'read' }),
        new RecordingPass('grade', log, { swap: true, drawsInto: 'write' }),
        new RecordingPass('ghosts', log, { swap: false, drawsInto: 'read' }),
        new RecordingPass('output', log, { swap: true, drawsInto: 'write' }),
    ];
}

const rendererStub = () => ({
    getPixelRatio: () => 1,
    getSize: (v) => v.set(64, 36),
    getRenderTarget: () => null,
    setRenderTarget() {},
});

/** Game's #setupComposer arrangement: renderTarget2 = readBuffer = the scene target. */
function gameComposer(renderer) {
    const scene = new THREE.WebGLRenderTarget(64, 36, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(64, 36) });
    const ping = new THREE.WebGLRenderTarget(64, 36, { type: THREE.HalfFloatType });
    const composer = new EffectComposer(renderer, ping);
    composer.renderTarget2.dispose();
    composer.renderTarget2 = scene;
    composer.readBuffer = scene;
    return { composer, scene, ping };
}

await check('Only RenderPass writes the scene target; GTAO, bloom, grade, ghosts and Output rotate through A and B; each frame starts and ends with read = scene, write = A', () => {
    const renderer = rendererStub();
    const scene = new THREE.WebGLRenderTarget(64, 36, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(64, 36) });
    const ping = new THREE.WebGLRenderTarget(64, 36, { type: THREE.HalfFloatType });
    const composer = new PadokComposer(renderer, ping, scene);
    const log = [];
    for (const pass of ultraChain(log)) {
        composer.addPass(pass);
    }
    const A = composer.targetA;
    const B = composer.targetB;
    assert.equal(A, ping);
    assert.notEqual(B, A);
    assert.notEqual(B, scene);
    assert.equal(B.samples, 0, 'B carries no MSAA');
    assert.equal(B.depthTexture, null, 'nor a depth texture');
    for (let frame = 0; frame < 3; frame++) {
        log.length = 0;
        composer.render(1 / 60);
        const by = Object.fromEntries(log.map((entry) => [entry.pass, entry]));
        assert.deepEqual(log.filter((entry) => entry.draws === scene).map((entry) => entry.pass), ['render'], 'only RenderPass draws into the scene target');
        assert.equal(by.gtao.reads, scene);
        assert.equal(by.gtao.draws, A);
        assert.equal(by.bloom.draws, A, 'bloom composites into A, not the MSAA target');
        assert.equal(by.grade.reads, A);
        assert.equal(by.grade.draws, B);
        assert.equal(by.ghosts.draws, B, 'the ghosts add into the frame the grade wrote');
        assert.equal(by.output.reads, B);
        assert.equal(by.output.draws, null, 'the last pass draws to the canvas');
        assert.equal(composer.readBuffer, scene, 'the roles are back: Game\'s swap-back check is a no-op');
        assert.equal(composer.writeBuffer, A);
    }
    // Without GTAO (Medium/High chain) it behaves as before: bloom into the
    // scene target, grade scene → A, Output reads A.
    const plainLog = [];
    const plain = new PadokComposer(renderer, ping.clone(), scene);
    for (const pass of ultraChain(plainLog).filter((pass) => pass.name !== 'gtao')) {
        plain.addPass(pass);
    }
    plain.render(1 / 60);
    const byPlain = Object.fromEntries(plainLog.map((entry) => [entry.pass, entry]));
    assert.equal(byPlain.bloom.draws, scene);
    assert.equal(byPlain.grade.reads, scene);
    assert.equal(byPlain.grade.draws, plain.targetA);
    assert.equal(byPlain.output.reads, plain.targetA);
    composer.dispose();
    plain.dispose();
});

await check('installPadokComposer converts Game\'s composer in place: passes kept, B allocated at A\'s size, scene/A/B resized together, all three disposed once', () => {
    const renderer = rendererStub();
    const { composer, scene, ping } = gameComposer(renderer);
    const log = [];
    const passes = ultraChain(log);
    for (const pass of passes) {
        composer.addPass(pass);
    }
    // The old chain: the grade writes the MSAA scene target (Ultra today).
    composer.render(1 / 60);
    assert.equal(log.find((entry) => entry.pass === 'grade').draws, scene, 'baseline: the old chain\'s grade writes into the scene target');
    const same = installPadokComposer(composer, scene);
    assert.equal(same, composer);
    assert.ok(composer instanceof PadokComposer);
    assert.equal(installPadokComposer(composer, scene), composer, 'idempotent');
    assert.deepEqual(composer.passes, passes);
    assert.equal(composer.targetA, ping);
    assert.deepEqual([composer.targetB.width, composer.targetB.height], [ping.width, ping.height]);
    log.length = 0;
    composer.render(1 / 60);
    assert.deepEqual(log.filter((entry) => entry.draws === scene).map((entry) => entry.pass), ['render']);
    assert.equal(composer.readBuffer, scene);
    composer.setPixelRatio(2);
    assert.deepEqual([scene.width, scene.height, ping.width, ping.height, composer.targetB.width, composer.targetB.height], [128, 72, 128, 72, 128, 72]);
    const disposed = new Map([[scene, 0], [ping, 0], [composer.targetB, 0]]);
    for (const target of disposed.keys()) {
        target.addEventListener('dispose', () => disposed.set(target, disposed.get(target) + 1));
    }
    composer.dispose();
    assert.deepEqual([...disposed.values()], [1, 1, 1], 'scene, A and B freed once (the scene target used to be the composer\'s renderTarget2)');
});

await check('On a WEBGL_multisampled_render_to_texture context the real grade pass draws its onboard program on Ultra through PadokComposer (the old chain fell back to chase); onboardUsable says so', () => {
    const draws = [];
    let current = null;
    const renderer = {
        getPixelRatio: () => 1,
        getSize: (v) => v.set(64, 36),
        extensions: { has: (name) => name === 'WEBGL_multisampled_render_to_texture' },
        getRenderTarget: () => current,
        setRenderTarget: (target) => {
            current = target;
        },
        clear() {},
        render: (mesh) => draws.push([mesh.material.name, current]),
    };
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    for (const padok of [false, true]) {
        const { composer, scene } = gameComposer(renderer);
        const grade = createGradePass();
        bindGradeInputs(grade, { depthTexture: scene.depthTexture });
        composer.addPass(new RecordingPass('render', [], { swap: false, drawsInto: 'read' }));
        composer.addPass(new RecordingPass('gtao', [], { swap: true, drawsInto: 'write' }));
        composer.addPass(grade);
        composer.addPass(new RecordingPass('output', [], { swap: true, drawsInto: 'write' }));
        if (padok) {
            installPadokComposer(composer, scene);
        }
        const view = { camera, onboard: true, variant: 'onboard' };
        for (let frame = 0; frame < 3; frame++) {
            updateGradeView(grade, view);
            draws.length = 0;
            composer.render(1 / 60);
            if (!padok) {
                // Game's post-render swap-back (the old chain needs it).
                if (composer.readBuffer !== scene) {
                    composer.swapBuffers();
                }
            }
        }
        const last = draws.at(-1);
        if (padok) {
            assert.equal(last[0], 'PadokGradeOnboard', 'the onboard program draws');
            assert.equal(last[1], composer.targetB);
            assert.equal(grade.onboardFallback, false);
            assert.equal(grade.onboardUsable, true);
        } else {
            assert.equal(last[0], 'PadokGrade', 'the old chain: the chase fallback');
            assert.equal(last[1], scene);
            assert.equal(grade.onboardFallback, true);
            assert.equal(grade.onboardUsable, false);
        }
        composer.dispose();
        grade.dispose();
    }
});

await check('The lazy Ultra chunk brings it: ultraPostfx.js re-exports installPadokComposer; Game.js never imports padokComposer.js statically', () => {
    const ultra = readFileSync(resolve(ROOT, 'resources/js/game/ultraPostfx.js'), 'utf8');
    assert.match(ultra, /export \{ installPadokComposer, PadokComposer \} from '\.\/padokComposer\.js';/);
    const game = readFileSync(resolve(ROOT, 'resources/js/game/Game.js'), 'utf8');
    assert.doesNotMatch(game, /from '\.\/padokComposer\.js'/);
});

// ---------------------------------------------------------------- GPU part

const GPU_MODULE = `
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { record, fail, finish } from '/padok-harness.js';
import { bindGradeInputs, createGradePass, preserveSceneAlpha, updateGradeView } from '/game/postfx.js';
import { createUltraGtaoPass, installPadokComposer } from '/game/ultraPostfx.js';
import { getNoiseTexture } from '/game/noiseTex.js';

try {
    const W = 256;
    const H = 144;
    const canvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    renderer.toneMapping = THREE.NeutralToneMapping;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0.35, 0.5, 0.85);
    const camera = new THREE.PerspectiveCamera(60, W / H, 0.045, 2500);
    camera.position.set(0, 1.2, 4);
    camera.lookAt(0, 0.5, 0);
    camera.updateMatrixWorld();
    scene.add(new THREE.HemisphereLight(0xbfd4ff, 0x3a3020, 1.2));
    const sun = new THREE.DirectionalLight(0xffffff, 2.5);
    sun.position.set(3, 5, 2);
    scene.add(sun);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: 0x555555, roughness: 0.9 }));
    ground.rotation.x = -Math.PI / 2;
    scene.add(ground);
    for (let i = 0; i < 6; i++) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8 + 0.3 * i, 0.8), new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(i / 6, 0.6, 0.5), roughness: 0.5 }));
        box.position.set(-2.5 + i, 0.4, -i * 0.7);
        scene.add(box);
    }
    // A bright emitter so bloom has something to do.
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.2), new THREE.MeshBasicMaterial({ color: new THREE.Color(8, 7, 5) }));
    lamp.position.set(1.5, 1.6, -1);
    scene.add(lamp);

    const capture = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, depthBuffer: false });
    class CapturePass extends Pass {
        constructor() {
            super();
            this.needsSwap = false;
            this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
                uniforms: { tDiffuse: { value: null } },
                vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
                fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main() { gl_FragColor = texture2D(tDiffuse, vUv); }',
            }));
        }
        render(r, writeBuffer, readBuffer) {
            this.quad.material.uniforms.tDiffuse.value = readBuffer.texture;
            r.setRenderTarget(capture);
            this.quad.render(r);
        }
    }

    // Game's #setupComposer (Ultra), then optionally the PadokComposer upgrade.
    const build = (padok) => {
        const sceneTarget = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(W, H) });
        const ping = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType });
        const composer = new EffectComposer(renderer, ping);
        composer.renderTarget2.dispose();
        composer.renderTarget2 = sceneTarget;
        composer.readBuffer = sceneTarget;
        composer.addPass(new RenderPass(scene, camera));
        const bloom = new UnrealBloomPass(new THREE.Vector2(W, H), 0.3, 0.28, 1.08);
        preserveSceneAlpha(bloom);
        composer.addPass(bloom);
        const grade = createGradePass({ aspect: W / H });
        grade.uniforms.tNoise.value = getNoiseTexture(64);
        bindGradeInputs(grade, { depthTexture: sceneTarget.depthTexture, bloomPass: bloom });
        composer.addPass(grade);
        composer.addPass(new OutputPass());
        composer.addPass(new CapturePass());
        composer.insertPass(createUltraGtaoPass({ camera, depthTexture: sceneTarget.depthTexture }), 1);
        if (padok) installPadokComposer(composer, sceneTarget);
        return { composer, grade, sceneTarget };
    };
    const frame = (padok, onboard) => {
        const { composer, grade, sceneTarget } = build(padok);
        const view = { camera, onboard, variant: 'onboard', velocity: null };
        let pixels = null;
        for (let f = 0; f < 3; f++) {
            grade.uniforms.uTime.value = 1.5;
            grade.uniforms.uFrame.value = 9;
            grade.uniforms.uSpeed.value = 0;
            updateGradeView(grade, view);
            composer.render(1 / 60);
            if (composer.readBuffer !== sceneTarget) composer.swapBuffers();
        }
        pixels = new Float32Array(W * H * 4);
        renderer.readRenderTargetPixels(capture, 0, 0, W, H, pixels);
        const usedOnboard = grade.material !== grade.chaseMaterial;
        for (const pass of composer.passes) pass.dispose?.();
        composer.dispose();
        sceneTarget.depthTexture.dispose();
        return { pixels, usedOnboard };
    };
    const compare = (a, b) => {
        let differ = 0;
        let maxAbs = 0;
        for (let i = 0; i < a.length; i++) {
            const d = Math.abs(a[i] - b[i]);
            if (d > 0) differ++;
            maxAbs = Math.max(maxAbs, d);
        }
        return { differ, maxAbs };
    };
    for (const onboard of [false, true]) {
        const legacy = frame(false, onboard);
        const padok = frame(true, onboard);
        const r = compare(legacy.pixels, padok.pixels);
        let sum = 0;
        for (let i = 0; i < padok.pixels.length; i += 4) sum += padok.pixels[i + 1];
        record(\`Ultra \${onboard ? 'onboard' : 'chase'} frame through PadokComposer is bit-identical to the two-target chain (blur off)\`,
            r.differ === 0 && sum > 0.05 * W * H, JSON.stringify({ ...r, mean: sum / (W * H), legacyOnboard: legacy.usedOnboard, padokOnboard: padok.usedOnboard }));
    }
    const programs = renderer.info.programs ?? [];
    const broken = programs.filter((program) => program.diagnostics && program.diagnostics.runnable === false);
    record('every program compiled and linked', broken.length === 0, broken.map((p) => p.name).join(', '));
} catch (error) {
    fail(error);
}
finish();
`;

// PADOK_GPU_TIMEOUT_S (seconds) raises the harness's 180 s on a loaded machine.
const gpuTimeoutS = Number(process.env.PADOK_GPU_TIMEOUT_S);
const gpu = await runGpuHarness({ name: 'padok-composer', module: GPU_MODULE, minChecks: 3, timeoutMs: Number.isFinite(gpuTimeoutS) && gpuTimeoutS > 0 ? gpuTimeoutS * 1000 : undefined });
console.log(`padok-composer-selftest: ${checks} checks passed${gpu.skipped ? '' : ` + ${gpu.passed} on the GPU (SwiftShader)`}`);
