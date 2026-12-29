import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as THREE from 'three';

import { circuitFor } from '../../resources/js/game/circuits.js';
import { DRY_ROUGHNESS_FLOOR, PAINT, PHASE3, SPEC_AA, applySurfaceShaders, loadSurfacePhase3 } from '../../resources/js/game/surfaceShader.js';
import { prepareTrack } from '../../resources/js/game/track.js';

const data = JSON.parse(readFileSync('public/game-tracks/monza.json', 'utf8'));
const circuit = circuitFor(data.slug);
const track = prepareTrack(data, circuit);
const mix = (a, b, weight) => a * (1 - weight) + b * weight;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const near = (a, b) => Math.abs(a - b) < 0.00001;

for (const lowPower of [false, true]) {
    const material = new THREE.MeshStandardMaterial({ roughness: 0.9 });
    const controller = applySurfaceShaders({ asphalt: material }, track, {
        ...circuit, atmosphere: { ...circuit.atmosphere, night: true },
    }, { lowPower });
    const shader = {
        ...THREE.ShaderLib.physical,
        uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.physical.uniforms),
    };
    material.onBeforeCompile(shader, null);

    // Run the emitted scalar GLSL, without a GPU: the map-free branch is the
    // real phone path. This catches a floor after wet/paint as well as an
    // over-polished dry braking zone, rather than matching shader source text.
    const start = shader.fragmentShader.indexOf('float roughnessFactor = roughness;');
    const end = shader.fragmentShader.indexOf('#include <metalnessmap_fragment>', start);
    const scalar = shader.fragmentShader.slice(start, end)
        .replace(/#ifdef USE_ROUGHNESSMAP[\s\S]*?#endif/g, '')
        .replace(/\bfloat\b/g, 'let');
    const evaluate = new Function('roughness', 'sRub', 'sBrake', 'sPatch', 'sMarb', 'sPaint', 'uNightSheen', 'sWetK', 'mix', 'clamp', 'max', `${scalar}\nreturn roughnessFactor;`);
    const roughness = ({ base = 0.9, rubber = 1, brake = 1, patch = 1, marbles = 0, paint = 0, night = 0, wet = 0 } = {}) =>
        evaluate(base, rubber, brake, patch, marbles, paint, night, wet, mix, clamp, Math.max);

    const dry = roughness();
    const label = lowPower ? 'mobile' : 'desktop';
    assert.ok(dry >= 0.65, `dry braking zones should stay matte on ${label} (${dry})`);
    assert.ok(near(roughness({ base: 0.5 }), DRY_ROUGHNESS_FLOOR) && near(DRY_ROUGHNESS_FLOOR, 0.65), `the dry floor is 0.65 on ${label}`);
    assert.ok(dry < roughness({ rubber: 0, brake: 0, patch: 0 }), 'rubber should still subtly polish the racing line');
    assert.ok(roughness({ night: 1 }) < dry, 'night lighting retains its sheen');
    assert.ok(roughness({ wet: 0.5 }) < dry, 'rain progressively lowers roughness');
    assert.ok(near(roughness({ wet: 1 }), 0.06), 'the dry floor must not flatten puddle reflections');
    assert.ok(near(roughness({ paint: 1 }), PAINT.roughness) && near(PAINT.roughness, 0.6), 'paint is anti-skid matte (0.60), glossier than bare aggregate');
    assert.ok(near(roughness({ paint: 1, wet: 1 }), PAINT.wetRoughness), 'wet paint shines (0.05)');
    if (!lowPower) {
        // Marbles are loose, dull rubber: rougher than the clean road around them.
        assert.ok(roughness({ rubber: 0, brake: 0, patch: 0, marbles: 1 }) > roughness({ rubber: 0, brake: 0, patch: 0 }), 'marbles are rougher');
    }

    controller.dispose();
    material.dispose();
}

// ── S3 specular AA: run the emitted surfTapVar/surfSpecAA bodies ──
{
    const material = new THREE.MeshStandardMaterial({ roughness: 0.9 });
    const controller = applySurfaceShaders({ asphalt: material }, track, circuit, { tier: 'H' });
    const shader = {
        ...THREE.ShaderLib.physical,
        uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.physical.uniforms),
    };
    material.onBeforeCompile(shader, null);
    const body = (name) => {
        const match = new RegExp(`float ${name}\\((?:float|vec3) (\\w+)(?:, float (\\w+))?\\) \\{([\\s\\S]*?)\\n\\}`).exec(shader.fragmentShader);
        assert.ok(match, `${name} emitted`);
        return match;
    };
    const tap = body('surfTapVar');
    const tapVar = new Function(tap[1], 'length', 'max', tap[3].replace(/\bfloat\b/g, 'let'));
    const aa = body('surfSpecAA');
    const specAA = new Function(aa[1], aa[2], 'max', 'min', 'sqrt', aa[3].replace(/\bfloat\b/g, 'let'));
    const lengthOf = (n) => Math.hypot(...n);
    const varOf = (len) => tapVar([0, 0, len], lengthOf, Math.max);

    // 8-bit quantisation (|n| = 1 ± bias) is not roughness: the wet mirror survives near.
    for (const len of [1, 1 - SPEC_AA.bias * 0.95, 1 + SPEC_AA.bias, 1 - 0.0048]) {
        assert.equal(varOf(len), 0, `|n| ${len} → no variance`);
        assert.equal(specAA(0.06, varOf(len), Math.max, Math.min, Math.sqrt), 0.06);
    }
    // Monotonic in the variance, and in |n| shortening.
    let last = 0;
    for (const v of [0, 1e-4, 5e-4, 1e-3, 5e-3, 0.02, 0.1, 0.5]) {
        const r = specAA(0.06, v, Math.max, Math.min, Math.sqrt);
        assert.ok(r >= last, `monotonic at v ${v}`);
        last = r;
    }
    assert.ok(varOf(0.98) > varOf(0.99) && varOf(0.99) > 0, 'shorter mean normal → more variance');
    // What it does to the real normal map's mip variance (~0.0017, measured):
    // wet 0.06 → ≈ 0.2 at range, dry asphalt and paint barely move.
    const far = 0.0017 * SPEC_AA.k;
    assert.ok(specAA(0.06, far * 0.5, Math.max, Math.min, Math.sqrt) < 0.2, 'wet film keeps a gloss at range');
    assert.ok(Math.abs(specAA(0.68, far, Math.max, Math.min, Math.sqrt) - 0.68) < 0.005, 'dry asphalt unchanged');
    assert.ok(specAA(0.3, 2, Math.max, Math.min, Math.sqrt) <= 1, 'capped at 1');
    controller.dispose();
    material.dispose();
}

// ── Phase 3 (FEATURE_GAME_VISUALS_V2): R1 v2, R2, W2 on desktop and phone ──
// Its GLSL ships in the lazy trackWear.js chunk.
assert.ok((await loadSurfacePhase3()) !== null);
for (const [tier, lowPower] of [['B', false], ['H', false], ['P', true]]) {
    const material = new THREE.MeshStandardMaterial({ roughness: 0.9 });
    const controller = applySurfaceShaders({ asphalt: material }, track, circuit, { tier, lowPower, visualsV2: true, phase3: true });
    const shader = { ...THREE.ShaderLib.physical, uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.physical.uniforms) };
    material.onBeforeCompile(shader, null);
    const start = shader.fragmentShader.indexOf('float roughnessFactor = roughness;');
    const end = shader.fragmentShader.indexOf('#include <metalnessmap_fragment>', start);
    const scalar = shader.fragmentShader.slice(start, end)
        .replace(/#ifdef USE_ROUGHNESSMAP[\s\S]*?#endif/g, '')
        .replace(/\bfloat\b/g, 'let');
    const names = [...new Set(scalar.match(/\b[su][A-Z]\w*/g) ?? [])];
    const evaluate = new Function('roughness', ...names, 'mix', 'clamp', 'max', `${scalar}\nreturn roughnessFactor;`);
    const roughness = (values = {}) => evaluate(values.base ?? 0.9 * 0.93, ...names.map((name) => values[name] ?? 0), mix, clamp, Math.max);
    const label = `${tier} + flag`;
    assert.ok(near(roughness({ base: 0.5 }), DRY_ROUGHNESS_FLOOR), `${label}: the 0.65 dry floor stays`);
    assert.ok(roughness() >= 0.65 && roughness({ sRub: 1 }) >= 0.65, `${label}: the dry road and line stay matte`);
    assert.ok(near(roughness({ sRub: 1 }), PHASE3.line * (lowPower ? 0.7 : 1) + roughness() * (lowPower ? 0.3 : 0)) || roughness({ sRub: 1 }) < roughness(), `${label}: the rubbered line polishes`);
    assert.ok(near(roughness({ uWet: 1 }), PHASE3.film), `${label}: the wet film is ${PHASE3.film} (W2)`);
    assert.ok(near(roughness({ uWet: 1, sPuddle: 1 }), PHASE3.puddle), `${label}: puddles at three's floor ${PHASE3.puddle}`);
    assert.ok(near(roughness({ uWet: 1, sPaint: 1 }), PAINT.wetRoughness), `${label}: wet paint 0.05`);
    assert.ok(near(roughness({ sPaint: 1 }), PAINT.roughness), `${label}: dry paint 0.60`);
    if (!lowPower) {
        assert.ok(roughness({ sDust: 1 }) > roughness(), `${label}: off-line dust is rougher`);
        assert.ok(near(roughness({ sLock: 1 }), PHASE3.lock), `${label}: lock-up streaks 0.6`);
    }
    controller.dispose();
    material.dispose();
}

console.log('Асфалт: матова суха линия (под 0.65), матова боя 0.60, мокра боя 0.05, запазен мокър/нощен блясък и S3 без фалшива грапавост — OK.');
