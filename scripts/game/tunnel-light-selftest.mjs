/**
 * The tunnel light contract (tunnelLight.js, ultra-plan §4 / M13): openness
 * k and inside depth along the lap, the luminaire colour and level (the
 * lamps carry the bore, step 5 fix round), the cockpit's scale against the
 * exposure keys, the uniform packing, allocation-free use, and the GLSL twin
 * against the JS on the GPU.
 *
 *   node scripts/game/tunnel-light-selftest.mjs [--gpu | --no-gpu]
 *
 * GPU part: headless Chromium/SwiftShader (scripts/game/lib/gpu-harness.mjs);
 * --no-gpu skips it, --gpu fails when no browser is found.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CIRCUITS } from '../../resources/js/game/circuits.js';
import { tunnelDarknessFor, tunnelDarknessLitFor } from '../../resources/js/game/exposureKeys.js';
import { surfaceFeatures } from '../../resources/js/game/surfaceShader.js';
import {
    TUNNEL_LIGHT,
    TUNNEL_OPENNESS_GLSL,
    cctToLinearSrgb,
    tunnelInside,
    tunnelOpenness,
    writeTunnelUniform,
} from '../../resources/js/game/tunnelLight.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { runGpuHarness } from './lib/gpu-harness.mjs';

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const near = (actual, expected, message, eps = 1e-9) => assert.ok(Math.abs(actual - expected) <= eps, `${message}: ${actual} ≠ ${expected}`);
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const MONACO = CIRCUITS.monaco.tunnel;

check('the constants: k 0.02 inside, 15 m ramps, a 5000 K neutral LED (O4) at 0.23, luminance = colour × level', () => {
    assert.ok(Object.isFrozen(TUNNEL_LIGHT) && Object.isFrozen(TUNNEL_LIGHT.color) && Object.isFrozen(TUNNEL_LIGHT.luminance));
    assert.equal(TUNNEL_LIGHT.kInside, 0.02);
    assert.equal(TUNNEL_LIGHT.irradiance, 0.23);
    assert.equal(TUNNEL_LIGHT.rampM, 15);
    assert.equal(TUNNEL_LIGHT.cctK, 5000);
    near(luma(TUNNEL_LIGHT.color), 1, 'unit luminance', 1e-9);
    for (let i = 0; i < 3; i++) {
        near(TUNNEL_LIGHT.luminance[i], TUNNEL_LIGHT.color[i] * TUNNEL_LIGHT.irradiance, `luminance[${i}]`, 1e-12);
    }
    // Neutral LED: inside O4's allowed 4500–5700 K, far from the old orange
    // halogen strip (0xffb45e is B/R 0.11 in linear sRGB).
    const [r, g, b] = TUNNEL_LIGHT.color;
    const ratio = (kelvin) => cctToLinearSrgb(kelvin)[2] / cctToLinearSrgb(kelvin)[0];
    assert.ok(r > g && g > b, 'warm-neutral, not blue');
    assert.ok(b / r >= ratio(4500) && b / r <= ratio(5700), `B/R ${(b / r).toFixed(2)} outside 4500–5700 K`);
    assert.ok(b / r > 5 * 0.112, 'not the halogen orange');
});

{
    // The game's sky on an upward-facing road (IBL 0.5 + hemisphere 0.3) measured 2.6 at Monaco's day preset;
    // the shader adds sky·k + lamps·(1 − k). At k 0.1 with lamps at 0.018 the residual sky was 82 % of the
    // lit road's light and tinted it navy (step 5 QA): the lamps must dominate over the whole sky range.
    const sun = 2.2 * Math.sin((52 * Math.PI) / 180);
    const interior = (sky) => TUNNEL_LIGHT.kInside * sky + TUNNEL_LIGHT.irradiance * (1 - TUNNEL_LIGHT.kInside);
    const lampShare = (sky) => (TUNNEL_LIGHT.irradiance * (1 - TUNNEL_LIGHT.kInside)) / interior(sky);
    const stops = (sky) => Math.log2((sun + sky) / interior(sky));
    check(`the lamps carry the bore: ${(100 * lampShare(2.6)).toFixed(0)} % of the interior at Monaco's day sky (2.6), ${(100 * lampShare(1.9)).toFixed(0)} % at 1.9; ${stops(1.9).toFixed(2)}–${stops(2.6).toFixed(2)} stops under sunlit asphalt (the level the exposure keys metered)`, () => {
        for (const sky of [1.9, 2.2, 2.6]) {
            assert.ok(lampShare(sky) >= 0.8, `sky ${sky}: lamps ${lampShare(sky).toFixed(2)} of the interior`);
            assert.ok(stops(sky) >= 3.7 && stops(sky) <= 4.1, `sky ${sky}: ${stops(sky).toFixed(2)} stops`);
        }
        near(TUNNEL_LIGHT.evBelowSun, stops(2.6), 'evBelowSun is derived, at the calibration sky', 1e-12);
        // The interior keeps the round-2 level the exposure keys were metered at (0.1·2.6 + 0.018·0.9 = 0.276).
        near(interior(2.6), 0.276, 'the interior level', 0.01);
    });
}

check(`the cockpit's lit scale [${TUNNEL_LIGHT.cockpitScale.map((v) => v.toFixed(3)).join(', ')}] (desktop, phone) is 2^−(ΔD + eyeExtraEV): the eye's whole compensation (ΔD from the keys when exposureKeys carries the lit value)`, () => {
    assert.ok(Object.isFrozen(TUNNEL_LIGHT.cockpitScale) && Object.isFrozen(TUNNEL_LIGHT.eyeExtraEV));
    assert.deepEqual(TUNNEL_LIGHT.eyeExtraEV, [0.47, 2.1]);
    for (const scale of TUNNEL_LIGHT.cockpitScale) {
        assert.ok(scale > 0 && scale < 1);
    }
    near(Math.log2(TUNNEL_LIGHT.cockpitScale[0] / TUNNEL_LIGHT.cockpitScale[1]), TUNNEL_LIGHT.eyeExtraEV[1] - TUNNEL_LIGHT.eyeExtraEV[0], 'the phone\'s extra, on the cockpit too', 1e-12);
    const lit = tunnelDarknessLitFor('monaco', 'onboard');
    if (lit === null) {
        console.log('  (exposureKeys.js has no lit tunnel darkness yet: the INT keys diff adds it)');
        return;
    }
    const deltaD = lit - tunnelDarknessFor('monaco', 'onboard');
    near(-Math.log2(TUNNEL_LIGHT.cockpitScale[0]), deltaD + TUNNEL_LIGHT.eyeExtraEV[0], 'ΔD (onboard) + the desktop extra', 0.05);
});

check('blackbody colour: unit luminance, D65-white near 6504 K, warmer below, cooler above', () => {
    let previousRatio = Infinity;
    for (let kelvin = 1667; kelvin <= 25000; kelvin += 250) {
        const rgb = cctToLinearSrgb(kelvin);
        near(luma(rgb), 1, `${kelvin} K luma`, 1e-9);
        assert.ok(rgb.every((c) => c >= 0 && Number.isFinite(c)), `${kelvin} K finite, non-negative`);
        const ratio = rgb[0] / Math.max(rgb[2], 1e-6);
        assert.ok(ratio <= previousRatio + 1e-9, `${kelvin} K: R/B falls with temperature`);
        previousRatio = ratio;
    }
    const white = cctToLinearSrgb(6504);
    for (const channel of white) {
        near(channel, 1, '6504 K ≈ white', 0.06);
    }
    assert.deepEqual(cctToLinearSrgb(500), cctToLinearSrgb(1667), 'clamped below');
    assert.deepEqual(cctToLinearSrgb(90000), cctToLinearSrgb(25000), 'clamped above');
    const out = new Float32Array(3);
    assert.equal(cctToLinearSrgb(4500, out), out);
});

check(`Monaco (${MONACO.from}–${MONACO.to} m): open outside and at the portals, kInside from 15 m in, symmetric ramps`, () => {
    for (const s of [0, 500, MONACO.from - 20, MONACO.from - 0.01, MONACO.from, MONACO.to, MONACO.to + 0.01, MONACO.to + 50, 3000]) {
        assert.equal(tunnelOpenness(s, MONACO), 1, `${s} m`);
        assert.equal(tunnelInside(s, MONACO), 0, `${s} m`);
    }
    for (const s of [MONACO.from + 15, MONACO.from + 100, (MONACO.from + MONACO.to) / 2, MONACO.to - 15]) {
        near(tunnelOpenness(s, MONACO), TUNNEL_LIGHT.kInside, `${s} m`, 1e-12);
        near(tunnelInside(s, MONACO), 1, `${s} m`, 1e-12);
    }
    for (let d = 0; d <= 15; d += 0.5) {
        near(tunnelOpenness(MONACO.from + d, MONACO), tunnelOpenness(MONACO.to - d, MONACO), `symmetric at ${d} m`, 1e-12);
    }
    near(tunnelInside(MONACO.from + 7.5, MONACO), 0.5, 'half way through the ramp', 1e-12);
});

check('the ramp is monotone and C1: no Mach band on the road at either end', () => {
    let previous = 1;
    const step = 0.01;
    for (let s = MONACO.from - 1; s <= MONACO.from + 16; s += step) {
        const k = tunnelOpenness(s, MONACO);
        assert.ok(k <= previous + 1e-12, `monotone at ${s.toFixed(2)} m`);
        previous = k;
    }
    for (const edge of [MONACO.from, MONACO.from + TUNNEL_LIGHT.rampM]) {
        const slope = (tunnelOpenness(edge + 1e-3, MONACO) - tunnelOpenness(edge - 1e-3, MONACO)) / 2e-3;
        assert.ok(Math.abs(slope) < 1e-3, `slope ${slope} at ${edge} m`);
    }
});

check('no tunnel, an inverted or a short tunnel, and bad progress', () => {
    for (const tunnel of [undefined, null, { from: 500, to: 500 }, { from: 600, to: 500 }]) {
        assert.equal(tunnelOpenness(700, tunnel), 1);
        assert.equal(tunnelInside(550, tunnel), 0);
    }
    const short = { from: 100, to: 120 };
    const middle = tunnelOpenness(110, short);
    assert.ok(middle > TUNNEL_LIGHT.kInside && middle < 1, 'a 20 m tunnel never reaches full depth');
    near(tunnelOpenness(105, short), tunnelOpenness(115, short), 'short tunnel symmetric', 1e-12);
    assert.equal(tunnelOpenness(Number.NaN, MONACO), 1);
    assert.equal(tunnelOpenness(1300, MONACO, { rampM: 0, kInside: 0.25 }), 0.25, 'a zero ramp is a hard step');
});

check('uniform packing: (from, to, rampM, kInside); no tunnel packs from > to', () => {
    const array = writeTunnelUniform(MONACO, [0, 0, 0, 0]);
    assert.deepEqual(array, [MONACO.from, MONACO.to, 15, TUNNEL_LIGHT.kInside]);
    const vector = { x: 0, y: 0, z: 0, w: 0, set(x, y, z, w) { Object.assign(this, { x, y, z, w }); return this; } };
    writeTunnelUniform(null, vector);
    assert.ok(vector.x > vector.y, 'disabled sentinel');
    assert.equal(vector.z, 15);
    const typed = new Float32Array(4);
    assert.equal(writeTunnelUniform(MONACO, typed), typed, 'a Float32Array is filled by index, not through its own set()');
    assert.deepEqual([...typed], [MONACO.from, MONACO.to, 15, Math.fround(TUNNEL_LIGHT.kInside)]);
});

check('circuits with a tunnel pack a valid span', () => {
    const withTunnels = Object.entries(CIRCUITS).filter(([, circuit]) => circuit.tunnel);
    assert.ok(withTunnels.length >= 1);
    for (const [slug, circuit] of withTunnels) {
        assert.ok(circuit.tunnel.to - circuit.tunnel.from > 2 * TUNNEL_LIGHT.rampM, `${slug}: longer than both ramps`);
    }
});

check('O4 waits for FEATURE_GAME_VISUALS_V2: the LED gallery strip and heads only with the flag, the halogen ones without', () => {
    // decor.js needs a DOM, so its gallery strip is pinned in the source;
    // night-lighting-selftest builds the tunnel heads both ways.
    const decor = readFileSync('resources/js/game/decor.js', 'utf8');
    assert.match(decor, /opts\.visualsV2\s*\?\s*new THREE\.MeshStandardMaterial\(\{ color: 0x121212, emissive: new THREE\.Color\(\)\.setRGB\(led\[0\] \* 0\.55, led\[1\] \* 0\.55, led\[2\] \* 0\.55\)/, 'flag: the LED strip');
    assert.match(decor, /:\s*new THREE\.MeshStandardMaterial\(\{ color: 0x1a1208, emissive: 0xffb45e, emissiveIntensity: 2\.5/, 'no flag: the halogen strip as before');
    assert.match(decor, /visualsV2: options\.visualsV2 === true,/, 'buildCircuitDecor reads the flag');
    assert.match(readFileSync('resources/js/game/mesh.js', 'utf8'), /visualsV2: options\.visualsV2 === true,/, 'buildTrackMeshes passes it on');
});

check('every surface in the bore takes the openness (asphalt, run-off, grass and, step 5 U6, the kerb); R and tunnel-less circuits keep their programs', () => {
    for (const tier of ['P', 'B', 'H', 'U']) {
        for (const v3 of [false, true]) {
            for (const kind of ['asphalt', 'runoff', 'grass', 'kerb']) {
                const f = surfaceFeatures(kind, { tier, detail: tier !== 'P', tunnel: true, v3 });
                assert.ok(f.tunnel && f.attributes, `${kind} ${tier}${v3 ? ' v3' : ''}: openness from its own aAlong`);
            }
            for (const kind of ['gravel', 'terrain']) {
                assert.equal(surfaceFeatures(kind, { tier, detail: tier !== 'P', tunnel: true, v3 }).tunnel, false, `${kind}: never in a bore`);
            }
            // Without a tunnel the kerb is exactly what it was (attributes only with the wear atlas).
            const plain = surfaceFeatures('kerb', { tier, detail: tier !== 'P', tunnel: false, v3 });
            assert.equal(plain.tunnel, false);
            assert.equal(plain.attributes, plain.wear);
        }
    }
    for (const kind of ['asphalt', 'kerb']) {
        assert.equal(surfaceFeatures(kind, { tier: 'R', tunnel: true }).tunnel, false, `${kind}: rescue stays frozen`);
        assert.equal(surfaceFeatures('kerb', { tier: 'R', tunnel: true }).attributes, false);
    }
});

check('the GLSL twin is include-guarded and names its inputs', () => {
    assert.match(TUNNEL_OPENNESS_GLSL, /#ifndef PADOK_TUNNEL_OPENNESS/);
    assert.match(TUNNEL_OPENNESS_GLSL, /float padokTunnelOpenness\( float s, vec4 tunnel \)/);
    assert.match(TUNNEL_OPENNESS_GLSL, /float padokTunnelInside\( float s, vec4 tunnel \)/);
});

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    check(`per-frame use allocates nothing on TurboFan (median ${clean.toFixed(2)} B/call; the leak control sees ${leak.toFixed(0)})`, () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `tunnel light helpers allocate ${clean.toFixed(1)} B/call`);
    });
}

// ── GPU: the GLSL twin against the JS ────────────────────────────────────

const GPU_MODULE = `
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { record, finish, fail } from '/padok-harness.js';
import { TUNNEL_OPENNESS_GLSL, tunnelOpenness, tunnelInside, writeTunnelUniform } from '/game/tunnelLight.js';

try {
    const W = 512;
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false });
    renderer.setPixelRatio(1);
    renderer.setSize(W, 1, false);
    const target = new THREE.WebGLRenderTarget(W, 1, { type: THREE.FloatType, depthBuffer: false });
    const cases = [
        ['Monaco', { from: 1140, to: 1500 }, 1100, 1540],
        ['short tunnel', { from: 100, to: 120 }, 90, 130],
        ['no tunnel', null, 0, 3000],
    ];
    const material = new THREE.ShaderMaterial({
        uniforms: { uTunnel: { value: new THREE.Vector4() }, uRange: { value: new THREE.Vector2() } },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: TUNNEL_OPENNESS_GLSL + \`
            uniform vec4 uTunnel;
            uniform vec2 uRange;
            varying vec2 vUv;
            void main() {
                float s = mix( uRange.x, uRange.y, ( floor( gl_FragCoord.x ) ) / \${W - 1}.0 );
                gl_FragColor = vec4( padokTunnelOpenness( s, uTunnel ), padokTunnelInside( s, uTunnel ), s, 1.0 );
            }
        \`,
    });
    const quad = new FullScreenQuad(material);
    const pixels = new Float32Array(W * 4);
    for (const [name, tunnel, from, to] of cases) {
        writeTunnelUniform(tunnel, material.uniforms.uTunnel.value);
        material.uniforms.uRange.value.set(from, to);
        renderer.setRenderTarget(target);
        quad.render(renderer);
        renderer.readRenderTargetPixels(target, 0, 0, W, 1, pixels);
        let worstK = 0;
        let worstInside = 0;
        for (let i = 0; i < W; i++) {
            const s = pixels[i * 4 + 2];
            worstK = Math.max(worstK, Math.abs(pixels[i * 4] - tunnelOpenness(s, tunnel)));
            worstInside = Math.max(worstInside, Math.abs(pixels[i * 4 + 1] - tunnelInside(s, tunnel)));
        }
        record(name + ': GLSL padokTunnelOpenness matches tunnelOpenness', worstK < 1e-4, 'max |Δk| ' + worstK.toExponential(2));
        record(name + ': GLSL padokTunnelInside matches tunnelInside', worstInside < 1e-4, 'max |Δ| ' + worstInside.toExponential(2));
    }
    const broken = (renderer.info.programs ?? []).filter((program) => program.diagnostics && program.diagnostics.runnable === false);
    record('the tunnel program compiles and links', broken.length === 0, broken.map((p) => p.name).join(', '));
    quad.dispose();
    material.dispose();
    target.dispose();
    renderer.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

const gpu = await runGpuHarness({ name: 'tunnel light', module: GPU_MODULE, minChecks: 7 });

console.log(`\nTunnel light: ${checks} checks passed${gpu.passed ? ` + ${gpu.passed} on the GPU (SwiftShader)` : ''}.`);

/**
 * The per-frame API as the loop drives it, for the allocation probe.
 *
 * @param {boolean} leak  Control run: also keeps one object per call alive
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const tunnel = { from: 1140, to: 1500 };
    const packed = new Float32Array(4);
    const sink = new Float64Array(1);
    const kept = new Array(64).fill(null);
    return (i) => {
        const s = 1100 + (i % 450) * 0.97;
        sink[0] += tunnelOpenness(s, tunnel) + tunnelInside(s, tunnel);
        writeTunnelUniform(i % 3 === 0 ? null : tunnel, packed);
        sink[0] += packed[3];
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}
