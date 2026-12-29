import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { createAtmosphere } from '../../resources/js/game/atmosphere.js';
import { CIRCUITS, circuitFor } from '../../resources/js/game/circuits.js';
import { NIGHT_FLOOD, nightFlood } from '../../resources/js/game/nightFlood.js';
import { createNightLights } from '../../resources/js/game/nightLights.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { TUNNEL_LIGHT } from '../../resources/js/game/tunnelLight.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'), { frames: 4000 });
    process.exit(0);
}

const data = JSON.parse(readFileSync('public/game-tracks/bahrain.json', 'utf8'));
const circuit = circuitFor(data.slug);
const track = prepareTrack(data, circuit);

// Artificial floodlight bounce must survive a black sky and a sky resample.
// Daylight continues to follow the sampled sky, preserving the HDRI transition.
for (const slug of ['bahrain', 'monza']) {
    const scene = new THREE.Scene();
    const hemisphere = new THREE.HemisphereLight();
    const renderer = { toneMappingExposure: 0.9 };
    const atmosphere = createAtmosphere({ renderer, scene, circuit: circuitFor(slug), hemisphere, lowPower: true });
    const black = new THREE.DataTexture(new Float32Array(16 * 8 * 4), 16, 8, THREE.RGBAFormat, THREE.FloatType);
    const bright = new THREE.DataTexture(new Float32Array(16 * 8 * 4).fill(0.8), 16, 8, THREE.RGBAFormat, THREE.FloatType);
    atmosphere.sampleSky({ hdr: black });
    const darkSkyFill = hemisphere.color.clone();
    const darkHorizon = atmosphere.horizon.clone();
    atmosphere.sampleSky({ hdr: bright });
    assert.notDeepEqual(atmosphere.horizon, darkHorizon, 'fog must still track sky brightness');
    if (atmosphere.night) {
        assert.deepEqual(hemisphere.color, darkSkyFill, 'night ambient fill must not depend on sky brightness');
    } else {
        assert.notDeepEqual(hemisphere.color, darkSkyFill, 'day ambient fill must continue to follow the sky');
    }
    atmosphere.dispose();
    assert.equal(renderer.toneMappingExposure, 0.9, 'disposing restores exposure');
    assert.equal(scene.children.length, 0, 'atmosphere removes its objects');
    black.dispose();
    bright.dispose();
}

for (const lowPower of [false, true]) {
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight(circuit.atmosphere.sunColor, circuit.atmosphere.sunIntensity);
    sun.position.set(100, 180, -140);
    scene.add(sun);
    const originalColor = sun.color.clone();
    const originalIntensity = sun.intensity;
    const controller = createNightLights(scene, track, circuit, null, { lowPower, sun });
    const count = lowPower ? 2 : 4;
    assert.equal(controller.spotLights.length, count, 'spotlight budget stays fixed');
    assert.notDeepEqual(sun.color, originalColor, 'night key light receives the neutral floodlight tint');
    const lights = controller.spotLights.slice();
    const camera = new THREE.PerspectiveCamera();
    for (let row = 0; row < track.count; row += 13) {
        controller.update(0.1, { x: track.xs[row], z: track.zs[row] }, camera, row);
        assert.equal(scene.children.filter((child) => child.isLight).length, count + 2, 'no lights are added during a lap');
        assert.deepEqual(controller.spotLights, lights, 'the same spotlight objects are reused');
        assert.ok(lights.every((light) => Number.isFinite(light.intensity) && light.intensity >= 0));
    }
    controller.dispose();
    controller.dispose();
    assert.deepEqual(sun.color, originalColor, 'dispose restores the exact original linear key color');
    assert.equal(sun.intensity, originalIntensity, 'dispose restores key intensity');
    assert.deepEqual(scene.children, [sun], 'all temporary lights and effects are removed');
}

// The floodlit road (nightFlood.js): with visuals v2 the pools give a share of their old light, the key and the
// fill (the light on houses, trees and wire) stay to the bit, the wet streaks' sources too; off and rescue as before.
{
    const lap = (options) => {
        const scene = new THREE.Scene();
        const sun = new THREE.DirectionalLight(circuit.atmosphere.sunColor, circuit.atmosphere.sunIntensity);
        sun.position.set(100, 180, -140);
        scene.add(sun);
        const controller = createNightLights(scene, track, circuit, null, { sun, ...options });
        const camera = new THREE.PerspectiveCamera();
        const pools = [];
        const out = new Float32Array(8 * 8);
        for (let row = 0; row < track.count; row += 7) {
            controller.update(0.1, { x: track.xs[row], z: track.zs[row] }, camera, row);
            pools.push(...controller.spotLights.map((light) => light.intensity));
        }
        const seen = { pools, key: sun.intensity, colour: sun.color.getHex(), fill: controller.fillLight.intensity, streaks: controller.emitters(out, 0, 4) > 0 ? [...out] : [] };
        controller.dispose();
        return seen;
    };
    for (const lowPower of [false, true]) {
        const before = lap({ lowPower });
        const flood = lap({ lowPower, visualsV2: true });
        assert.ok(Math.max(...before.pools) > 400 && before.streaks.length > 0, 'the lap has pools and streaks');
        flood.pools.forEach((intensity, k) => assert.ok(Math.abs(intensity - before.pools[k] * NIGHT_FLOOD.pool) < 1e-9, `pool ${k}`));
        for (const part of ['key', 'colour', 'fill', 'streaks']) {
            assert.deepEqual(flood[part], before[part], `${part}: as without the floodlight`);
        }
        assert.deepEqual(lap({ lowPower, visualsV2: true, rescue: true }).pools, before.pools, 'rescue keeps its pools');
    }
    assert.equal(nightFlood(circuitFor('monza'), true).pool, 1, 'nothing by day');
    assert.equal(nightFlood(circuit, false).car, 1, 'nothing without visuals v2');
}

// Wet-streak sources (U-RIG wetStreaks, ultra plan v2 §5.8): the floodlight
// heads nearest the car, 8 floats each, kind 1; none on day circuits.
{
    const scene = new THREE.Scene();
    const controller = createNightLights(scene, track, circuit, null, {});
    const out = new Float32Array(18 * 8);
    assert.equal(controller.emitters(out), 0, 'nothing before the first update resolves the car row');
    const row = 120;
    controller.update(0.016, { x: track.xs[row], z: track.zs[row] }, new THREE.PerspectiveCamera(), row);
    const n = controller.emitters(out);
    assert.ok(n > 0 && n <= 18, `${n} emitters`);
    let previous = -1;
    for (let k = 0; k < n; k++) {
        const o = k * 8;
        assert.equal(out[o + 7], 1, 'kind 1 (flood)');
        assert.ok(out[o + 6] > 0 && Number.isFinite(out[o + 1]), 'lit, finite');
        // Nearest first along the track.
        let ahead = nearestRow(track, out[o], out[o + 2]) - row;
        ahead -= ahead > track.count / 2 ? track.count : ahead < -track.count / 2 ? -track.count : 0;
        assert.ok(Math.abs(ahead) >= previous - 30, 'ordered by track distance (towers stand beside the track)');
        previous = Math.abs(ahead);
    }
    assert.equal(controller.emitters(out, 17), 1, 'writes only into the room left');
    controller.dispose();
    const day = createNightLights(new THREE.Scene(), track, circuitFor('monza'), null, {});
    assert.equal(day.emitters(out), 0, 'day circuit: no emitters');
    // The Monaco tunnel heads are dry: never listed. With FEATURE_GAME_VISUALS_V2
    // they wear the neutral LED colour (O4); without it the orange halogen as before.
    const monacoData = JSON.parse(readFileSync('public/game-tracks/monaco.json', 'utf8'));
    const monacoCircuit = circuitFor('monaco');
    const monacoTrack = prepareTrack(monacoData, monacoCircuit);
    const tunnelTint = (options) => {
        const monacoScene = new THREE.Scene();
        const tunnel = createNightLights(monacoScene, monacoTrack, monacoCircuit, null, options);
        tunnel.update(0.016, { x: monacoTrack.xs[300], z: monacoTrack.zs[300] }, new THREE.PerspectiveCamera(), 300);
        assert.equal(tunnel.emitters(out), 0, 'tunnel lamps are not wet-streak sources');
        const halo = monacoScene.getObjectByName('floodlightHalos').geometry.getAttribute('aColor');
        const cone = monacoScene.getObjectByName('floodlightCones').geometry.getAttribute('aColor');
        const tint = [halo.getX(0), halo.getY(0), halo.getZ(0)];
        assert.deepEqual([cone.getX(0), cone.getY(0), cone.getZ(0)], tint, 'cones match the halos');
        tunnel.dispose();
        return tint;
    };
    const led = tunnelTint({ visualsV2: true });
    const ratio = (TUNNEL_LIGHT.color[2] / TUNNEL_LIGHT.color[0]);
    assert.ok(Math.abs(led[2] / led[0] - ratio) < 1e-5, 'flag: tunnel heads in the neutral LED colour');
    const halogen = tunnelTint({});
    assert.ok(Math.abs(halogen[0] - 1.8) < 1e-6 && Math.abs(halogen[1] - 1.32) < 1e-6 && Math.abs(halogen[2] - 0.82) < 1e-6, 'no flag: the halogen heads as before');
    console.log('Нощно осветление: emitters() за мокрите отблясъци (най-близките прожектори, 8 числа) и неутрален LED в тунела — OK.');
}

// One light per lamp (step 7 W6 F5): decor.js hands over the lamp's own height, and the glow and the cone used to hang
// a second pole's length over it. On the six night circuits they hang at the lamp decor draws, the cone reaches a third of
// the way to the road, the real lights stay where their pools were tuned, the wet streaks run towards the lamp one sees,
// the pit lamps stay as they were, and no shader text moved.
{
    const drawing = { addColorStop() {} };
    const context = new Proxy(
        {
            measureText: (text) => ({ width: String(text).length * 10 }),
            createLinearGradient: () => drawing,
            createRadialGradient: () => drawing,
            createPattern: () => ({}),
            getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
        },
        { get: (target, key) => (key in target ? target[key] : () => {}) }
    );
    globalThis.document ??= { createElement: () => ({ width: 300, height: 150, getContext: () => context }) };
    const { buildCircuitDecor, createTerrainSampler } = await import('../../resources/js/game/decor.js');
    const POLE = 14.1;
    // nightLights.js PIT: the garages' front is 8 m high, its lamps hang 0.6 m under the edge.
    const PIT_LAMP = 7.4;
    const streaks = new Float32Array(18 * 8);
    const matrix = new THREE.Matrix4();
    const apex = new THREE.Vector3();
    const axis = new THREE.Vector3();
    const beam = new THREE.Vector3();
    const hash = (material) => createHash('sha1').update(material.vertexShader + material.fragmentShader).digest('hex').slice(0, 16);
    const nightSlugs = Object.keys(CIRCUITS).filter((slug) => CIRCUITS[slug].atmosphere.night === true);
    assert.equal(nightSlugs.length, 6);
    let lamps = 0;
    let glowing = 0;
    let pitLamps = 0;
    let flashing = 0;
    for (const slug of nightSlugs) {
        const style = circuitFor(slug);
        const lap = prepareTrack(JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8')), style);
        for (const lowPower of [false, true]) {
            const options = { lowPower, quality: null, look: style.look, maxAniso: 1, visualsV2: true };
            const decor = buildCircuitDecor(lap, style, createTerrainSampler(lap, style, options), options);
            // The lamp heads as they are drawn: the one glowing instanced box on top of the poles.
            let drawn = null;
            decor.group.traverse((object) => {
                if (object.isInstancedMesh && object.material.emissiveIntensity > 3 && object.geometry.type === 'BoxGeometry') {
                    drawn = object;
                }
            });
            assert.ok(drawn && drawn.count === decor.floodlights.length, `${slug}: decor's lamp heads`);
            drawn.geometry.computeBoundingBox();
            const middle = drawn.geometry.boundingBox.getCenter(new THREE.Vector3());

            const scene = new THREE.Scene();
            const controller = createNightLights(scene, lap, style, decor.floodlights, { lowPower, pitRange: decor.pitRange });
            const halos = scene.getObjectByName('floodlightHalos');
            const cones = scene.getObjectByName('floodlightCones');
            assert.ok(halos.count >= drawn.count && cones.count === halos.count, `${slug}: the floodlights come first, the pit lamps after them`);
            for (let n = 0; n < drawn.count; n++) {
                drawn.getMatrixAt(n, matrix);
                const lamp = middle.clone().applyMatrix4(matrix);
                halos.getMatrixAt(n, matrix);
                const glow = new THREE.Vector3().setFromMatrixPosition(matrix);
                assert.ok(glow.distanceTo(lamp) <= 0.5, `${slug} lamp ${n}: the glow hangs ${glow.distanceTo(lamp).toFixed(1)} m from it`);
                cones.getMatrixAt(n, matrix);
                apex.setFromMatrixPosition(matrix);
                assert.ok(apex.distanceTo(lamp) <= 0.5, `${slug} lamp ${n}: the cone starts ${apex.distanceTo(lamp).toFixed(1)} m from it`);
                // The cone's local -Y runs down the beam; its length is the instance's Y scale.
                axis.set(-matrix.elements[4], -matrix.elements[5], -matrix.elements[6]);
                const { index: row, light, glowOnly } = decor.floodlights[n];
                beam.set(lap.xs[row], lap.ys[row], lap.zs[row]).sub(apex);
                assert.ok(Math.abs(axis.length() / beam.length() - 0.33) < 1e-3, `${slug} lamp ${n}: the cone reaches ${(axis.length() / beam.length()).toFixed(2)} of the way to the road`);
                assert.ok(axis.angleTo(beam) < 1e-3, `${slug} lamp ${n}: the cone points at the road`);
                if (glowOnly) {
                    // N1: a lamp between two real lights; the next block checks that those do not see it.
                    assert.ok(light === undefined, `${slug} lamp ${n}: a glowOnly lamp names a light`);
                    glowing++;
                    continue;
                }
                // The real light of that lamp, once the car is beside it (a second step for a slot that had to fade out first):
                // 11 m beyond the road's edge on the lamp's row, where it stood when the lamp hung under it (W6 N1).
                controller.update(1, { x: lap.xs[row], z: lap.zs[row] }, null, row);
                controller.update(1, { x: lap.xs[row], z: lap.zs[row] }, null, row);
                const across = (light.x - lap.xs[row]) * lap.nx[row] + (light.z - lap.zs[row]) * lap.nz[row];
                assert.ok(Math.abs(Math.abs(across) - lap.halfWidths[row] - 11) < 0.01, `${slug} lamp ${n}: its light hangs ${(Math.abs(across) - lap.halfWidths[row]).toFixed(1)} m beyond the road's edge`);
                const spot = controller.spotLights.find((real) => Math.hypot(real.position.x - light.x, real.position.z - light.z) < 0.01);
                assert.ok(spot, `${slug} lamp ${n}: a real light where the nearest lamp names it`);
                assert.ok(Math.abs(spot.position.y - light.y - POLE) < 0.01, `${slug} lamp ${n}: the real light moved to ${(spot.position.y - light.y).toFixed(2)} m over that place`);
                const streak = Array.from({ length: controller.emitters(streaks) }, (_, k) => k * 8).find((o) => Math.hypot(streaks[o] - lamp.x, streaks[o + 2] - lamp.z) < 0.01);
                assert.ok(streak !== undefined, `${slug} lamp ${n}: a wet streak under the nearest lamp`);
                assert.ok(Math.abs(streaks[streak + 1] - spot.position.y) < 0.01, `${slug} lamp ${n}: the wet streak's source left the real light`);
                assert.equal(streaks[streak + 6], spot.intensity, `${slug} lamp ${n}: the wet streak is as strong as the real light`);
                lamps++;
            }
            for (let n = drawn.count; n < halos.count; n++) {
                halos.getMatrixAt(n, matrix);
                const [x, y, z] = matrix.elements.slice(12);
                cones.getMatrixAt(n, matrix);
                const row = nearestRow(lap, x, z);
                const beyond = Math.abs((x - lap.xs[row]) * lap.nx[row] + (z - lap.zs[row]) * lap.nz[row]) - lap.halfWidths[row];
                const lane = lap.ys[row] - beyond * 0.035;
                assert.ok(Math.abs(y - lane - PIT_LAMP) < 0.01, `${slug} pit lamp ${n - drawn.count}: ${(y - lane).toFixed(2)} m over the lane`);
                assert.ok(Math.abs(matrix.elements[13] - matrix.elements[5] - lane) < 0.01, `${slug} pit lamp ${n - drawn.count}: its cone does not reach the lane`);
                pitLamps++;
            }
            assert.equal(hash(halos.material), '97d2388facef56e4', 'the halo shader text');
            assert.equal(hash(cones.material), '96949a1507f2e1c2', 'the cone shader text');
            // The crowd's camera flashes: the one shader text of the three that blinks. Only where a stand is.
            const flashes = scene.getObjectByName('crowdFlashes');
            if (flashes) {
                assert.equal(hash(flashes.material), '8881fffddfe9d090', 'the crowd flash shader text');
                flashing++;
            }
            controller.dispose();
        }
    }
    assert.ok(pitLamps > 0 && flashing > 0 && glowing > 0, `${pitLamps} pit lamps, ${flashing} scenes with crowd flashes, ${glowing} lamps that only glow: nothing was checked`);
    console.log(`Нощно осветление: ореолът и конусът висят на самата лампа (${lamps} лампи със светлина и ${glowing} само със сияние на 6 писти, компютър и телефон), конусът е до средата; истинската светлина, мокрите отблясъци и ${pitLamps}-те пит лампи са по местата си — OK.`);
}

// N1 (step 7 W6): lamps set between today's carry `glowOnly`: they get a glow and a cone, but the real lights and the wet
// streaks stay on the same lamps. (The nearest lamps ahead win: at 60 m apart the lit road would end twice as near.)
{
    const row = (i) => ((i % track.count) + track.count) % track.count;
    const every = Math.round(120 / track.spacing);
    const lampAt = (i, side) => ({ x: track.xs[i] + track.nx[i] * side * 17, y: track.ys[i] + 14, z: track.zs[i] + track.nz[i] * side * 17, index: i });
    const today = [];
    const closer = [];
    for (let i = 0; i < track.count - every; i += every) {
        const side = (i / every) % 2 === 0 ? 1 : -1;
        today.push(lampAt(i, side));
        closer.push(lampAt(i, side), { ...lampAt(row(i + every / 2), -side), glowOnly: true });
    }
    for (const lowPower of [false, true]) {
        const [a, b] = [today, closer].map((lamps) => {
            const scene = new THREE.Scene();
            return { scene, lights: createNightLights(scene, track, circuit, lamps, { lowPower }) };
        });
        assert.equal(b.scene.getObjectByName('floodlightHalos').count, closer.length, 'every new lamp glows');
        assert.equal(b.scene.getObjectByName('floodlightCones').count, closer.length, 'and has its cone');
        assert.equal(a.scene.getObjectByName('floodlightHalos').count, today.length);
        const outA = new Float32Array(18 * 8);
        const outB = new Float32Array(18 * 8);
        for (let i = 0; i < track.count; i += 3) {
            for (const { lights } of [a, b]) {
                lights.update(0.05, { x: track.xs[i], z: track.zs[i] }, null, i);
            }
            a.lights.spotLights.forEach((light, k) => {
                const other = b.lights.spotLights[k];
                assert.ok(light.position.equals(other.position) && light.intensity === other.intensity, `row ${i}: real light ${k} stands on another lamp`);
            });
            assert.equal(a.lights.emitters(outA), b.lights.emitters(outB), `row ${i}: as many wet streaks`);
            assert.deepEqual(outB, outA, `row ${i}: the same wet streaks`);
        }
        a.lights.dispose();
        b.lights.dispose();
    }
    console.log('Нощно осветление: новите лампи само светят; истинските прожектори и мокрите отблясъци остават на старите — OK.');
}

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 8 });
    const leak = probeAllocations(self, 'leak');
    assert.ok(leak - clean >= 16, 'the probe sees one small object per call');
    assert.ok(clean < 8, `emitters() allocates ${clean.toFixed(1)} B/call`);
    console.log(`Нощно осветление: emitters() без алокации (${clean.toFixed(1)} B/call) — OK.`);
}

/**
 * @param {{count: number, xs: ArrayLike<number>, zs: ArrayLike<number>}} lap
 * @param {number} x
 * @param {number} z
 * @returns {number} The row whose centreline point is nearest
 */
function nearestRow(lap, x, z) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < lap.count; i++) {
        const d = (lap.xs[i] - x) ** 2 + (lap.zs[i] - z) ** 2;
        if (d < bestD) {
            bestD = d;
            best = i;
        }
    }

    return best;
}

/**
 * emitters() as the frame loop drives it (U-RIG's feed).
 *
 * @param {boolean} leak
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const data = JSON.parse(readFileSync('public/game-tracks/bahrain.json', 'utf8'));
    const style = circuitFor(data.slug);
    const probeTrack = prepareTrack(data, style);
    const lights = createNightLights(new THREE.Scene(), probeTrack, style, null, {});
    lights.update(0.016, { x: probeTrack.xs[50], z: probeTrack.zs[50] }, null, 50);
    const out = new Float32Array(18 * 8);
    const kept = new Array(64).fill(null);
    return (i) => {
        lights.emitters(out);
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

console.log('Нощно осветление: независим небесен fill, фиксирани 4/2 прожектора и възстановяване на сцената — OK.');
