/**
 * The weather's sky and light (ultra plan v2 D6/§5.9, U-ATMOS): which sky a
 * circuit gets per weather and tier (weatherSky.js), the overcast dome's CIE
 * shape and its anchor on the overcast photograph, the lighting snapshot per
 * preset × weather, the 2 s ease at 30/60/144 Hz, the flag-off and rescue
 * rules, the far-depth sun, the cloud transmittance and the rain's grade.
 *
 *   node scripts/game/weather-sky-selftest.mjs [--gpu | --no-gpu]
 *
 * GPU part (headless Chromium/SwiftShader, scripts/game/lib/gpu-harness.mjs):
 * the dome rendered into a cube (no sun disc, the CIE zenith/horizon ratio,
 * the horizon against the fog), R links no dome program, the flag-off cube
 * is today's cube bit for bit, the kept sky machinery (a prepared switch
 * links nothing on the swap; desktop's kept skies link once at warm(); no
 * ping-pong memory kept between uses), and a
 * ridge at 1800 m hides the far-depth sun.
 * --no-gpu skips it, --gpu fails when no browser is found.
 */

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import {
    FOG_UNIFORMS,
    PRESETS,
    WEATHER_WET,
    WET_GRADE,
    createAtmosphere,
    createLightingSnapshot,
    weatherGrade,
} from '../../resources/js/game/atmosphere.js';
import { WET_EV } from '../../resources/js/game/cameraModel.js';
import { circuitFor, lookFor } from '../../resources/js/game/circuits.js';
import { tunnelDarknessFor, tunnelDarknessLitFor } from '../../resources/js/game/exposureKeys.js';
import { NIGHT_SKY } from '../../resources/js/game/nightFlood.js';
import { TUNNEL_LIGHT, tunnelInside } from '../../resources/js/game/tunnelLight.js';
import { OVERCAST_DOME, domeBands, domeColors, domeRadiance, hdriFor, skyKey, skyPlanFor } from '../../resources/js/game/weatherSky.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { encodePng, runGpuHarness } from './lib/gpu-harness.mjs';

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
const luma = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const POSITION = new THREE.Vector3(0, 2, 0);
/** One circuit per lighting preset. */
const CIRCUITS = { day: 'monaco', golden: 'monza', overcast: 'spa', night: 'marina_bay' };
const LEGACY_SKY = { turbidity: 6, rayleigh: 2.2, mieCoefficient: 0.005, mieDirectionalG: 0.8 };

function make(slug, { visualsV2 = true, wet = false, rescue = false, lowPower = false } = {}) {
    const renderer = { toneMappingExposure: 1 };
    const circuit = circuitFor(slug);
    const atmosphere = createAtmosphere({ renderer, scene: new THREE.Scene(), circuit, slug, visualsV2, wet, rescue, lowPower });

    return { atmosphere, renderer, circuit, base: renderer.toneMappingExposure };
}

// ─── Which sky (weatherSky.js) ───────────────────────────────────────────────

check('skyPlanFor: the preset Preetham dry, the overcast dome in rain and on overcast circuits, R Preetham-only, night keeps its sky, flag off is today', () => {
    for (const [preset, slug] of Object.entries(CIRCUITS)) {
        const circuit = circuitFor(slug);
        assert.equal(lookFor(circuit).preset, preset);
        const night = preset === 'night';
        // Flag off: the pre-wave uniforms, the night sky's sun at −12°.
        const legacy = skyPlanFor(circuit, { legacy: true, wet: true, rescue: true });
        assert.equal(legacy.mode, 'preetham');
        assert.deepEqual({ ...legacy.sky }, LEGACY_SKY, `${slug} legacy uniforms`);
        assert.equal(legacy.sunElevation, night ? -12 : circuit.atmosphere.sunElevation);
        assert.equal(legacy.sunAzimuth, circuit.atmosphere.sunAzimuth);
        // Dry.
        const dry = skyPlanFor(circuit);
        assert.equal(dry.mode, preset === 'overcast' || night ? 'dome' : 'preetham', `${slug} dry`);
        if (dry.mode === 'preetham') {
            assert.equal(dry.sky, PRESETS[preset].sky, `${slug}: the preset's own Preetham uniforms`);
            assert.equal(dry.sunElevation, PRESETS[preset].skyElevation ?? circuit.atmosphere.sunElevation);
        }
        // Wet: the overcast dome everywhere but the night, whose own dome stays.
        const wet = skyPlanFor(circuit, { wet: true });
        assert.equal(wet.mode, 'dome', `${slug} wet`);
        if (night) {
            assert.deepEqual(wet, dry, `${slug}: rain changes nothing of the night sky`);
            const colors = domeColors(circuit, { zenith: new THREE.Color(), horizon: new THREE.Color(), ground: new THREE.Color() });
            assert.deepEqual([colors.zenith.toArray(), colors.horizon.toArray()], [[...NIGHT_SKY.zenith], [...NIGHT_SKY.horizon]], `${slug}: nightFlood.js's sky`);
        }
        assert.equal(wet.overcast, !night);
        // R: never the dome's program, the overcast Preetham uniforms instead.
        const rescue = skyPlanFor(circuit, { wet: true, rescue: true });
        assert.equal(rescue.mode, 'preetham', `${slug} R`);
        assert.equal(rescue.sky, night ? PRESETS.night.sky : PRESETS.overcast.sky, `${slug} R uniforms`);
    }
    // The day preset's Preetham is exactly today's uniforms: dry day circuits look as before.
    assert.deepEqual({ ...PRESETS.day.sky }, LEGACY_SKY);
});

check('hdriFor: the circuit photograph dry, the overcast photograph wet, none at night', () => {
    assert.equal(hdriFor(circuitFor('monza')), 'sky_2k');
    assert.equal(hdriFor(circuitFor('monza'), true), 'sky_overcast_2k');
    assert.equal(hdriFor(circuitFor('spa')), 'sky_overcast_2k');
    assert.equal(hdriFor(circuitFor('spa'), true), 'sky_overcast_2k');
    assert.equal(hdriFor(circuitFor('marina_bay')), null);
    assert.equal(hdriFor(circuitFor('marina_bay'), true), null);
});

check('the overcast dome: CIE L(θ) = Lz·(1 + 2 sin θ)/3, no azimuth term, anchored on sky_overcast_2k (30–40° band 1.40, 2–7° 0.78)', () => {
    const colors = domeColors(circuitFor('monza'), { zenith: new THREE.Color(), horizon: new THREE.Color(), ground: new THREE.Color() });
    const at = new THREE.Color();
    near(luma(domeRadiance(1, colors, at)) / luma(domeRadiance(0, colors, at)), 3, 'zenith/horizon', 0.03);
    for (let e = 0; e <= 90; e += 5) {
        const s = Math.sin((e * Math.PI) / 180);
        near(luma(domeRadiance(s, colors, at)) / luma(colors.zenith), (1 + 2 * s) / 3, `CIE at ${e}°`, 0.02);
    }
    // Band means the way atmosphere.sampleSky averages an equirect (uniform in elevation).
    const band = (from, to) => {
        let sum = 0;
        let n = 0;
        for (let e = from; e <= to; e += 0.05) {
            sum += luma(domeRadiance(Math.sin((e * Math.PI) / 180), colors, at));
            n++;
        }
        return sum / n;
    };
    near(band(30, 40), 1.4035, 'the 30–40° band against the photograph', 0.07);
    near(band(2, 7), 0.7825, 'the 2–7° band against the photograph', 0.06);
    // Below the horizon: dark ground, no step at the horizon.
    near(luma(domeRadiance(-1e-6, colors, at)), luma(colors.horizon), 'continuous at the horizon', 1e-4);
    near(luma(domeRadiance(-0.5, colors, at)) / luma(colors.horizon), OVERCAST_DOME.ground, 'ground level', 1e-9);
    // The horizon keeps a little of the circuit's hue (warm Monza vs cool Spa).
    const spa = domeColors(circuitFor('spa'), { zenith: new THREE.Color(), horizon: new THREE.Color(), ground: new THREE.Color() });
    assert.ok(colors.horizon.r / colors.horizon.b > spa.horizon.r / spa.horizon.b, "Monza's horizon is warmer than Spa's");
    near(luma(colors.horizon), luma(spa.horizon), 'the same level', 0.02);
});

check("a weather switch reads nothing back: the dome's bands from its CPU twin, a sky sampled before from the cache (skyKey)", () => {
    const monza = circuitFor('monza');
    assert.equal(skyKey(skyPlanFor(monza)), skyKey(skyPlanFor(monza)), 'the same plan, the same key');
    assert.notEqual(skyKey(skyPlanFor(monza)), skyKey(skyPlanFor(monza, { wet: true })));
    assert.notEqual(skyKey(skyPlanFor(monza)), skyKey(skyPlanFor(monza, { legacy: true })), 'golden vs the legacy day uniforms');
    // A cube readback counted on a stand-in renderer.
    let reads = 0;
    const renderer = {
        toneMappingExposure: 1,
        capabilities: { textureTypeReadable: () => true },
        readRenderTargetPixels: (target, x, y, w, h, buffer) => {
            reads++;
            buffer.fill(0.6);
        },
    };
    const cube = { isWebGLCubeRenderTarget: true, width: 16, texture: { type: THREE.FloatType } };
    const atmosphere = createAtmosphere({ renderer, scene: new THREE.Scene(), circuit: monza, slug: 'monza', cubeRT: cube, skyKey: 'dry', visualsV2: true });
    const setupReads = reads;
    assert.ok(setupReads > 0, 'the setup cube is read back');
    const horizon = atmosphere.horizon.clone();
    const bands = domeBands(monza, 256, { horizon: new THREE.Color(), zenith: new THREE.Color() });
    atmosphere.sampleSky({ bands });
    assert.equal(reads, setupReads, 'the dome: no readback');
    assert.notDeepEqual(atmosphere.horizon, horizon, 'the fog follows the dome');
    atmosphere.sampleSky({ cubeRT: cube, cacheKey: 'dry' });
    assert.equal(reads, setupReads, 'back to the sampled sky: no readback');
    near(atmosphere.horizon.r, horizon.r, 'the cached horizon', 1e-12);
    atmosphere.sampleSky({ cubeRT: cube, cacheKey: 'other' });
    assert.ok(reads > setupReads, 'an unknown sky is read back once');
    atmosphere.dispose();
    // The CPU bands sit on the dome's curve (the GPU part checks them against a rendered cube).
    const colors = domeColors(monza, { zenith: new THREE.Color(), horizon: new THREE.Color(), ground: new THREE.Color() });
    assert.ok(luma(bands.horizon) > luma(colors.horizon) && luma(bands.horizon) < luma(domeRadiance(Math.sin(0.13), colors, new THREE.Color())), 'the 2–7° band');
    assert.ok(luma(bands.zenith) > luma(domeRadiance(Math.sin(0.5), colors, new THREE.Color())) && luma(bands.zenith) < luma(domeRadiance(Math.sin(0.72), colors, new THREE.Color())), 'the 30–40° band');
});

// ─── The lighting snapshot (plan v2 §5.9) ────────────────────────────────────

check('lightingSnapshot per preset × weather: sun 0.2 / shadow 0.25 / sun specular 0.05 / IBL 0.22 / sky 0.45 in day rain; nights keep their floodlights', () => {
    const snap = createLightingSnapshot();
    const lines = [];
    for (const [preset, slug] of Object.entries(CIRCUITS)) {
        const night = preset === 'night';
        const dry = make(slug);
        dry.atmosphere.lightingSnapshot(snap);
        assert.equal(snap.sunScale, 1);
        assert.equal(snap.shadowStrength, 1);
        assert.equal(snap.sunSpecular, 1);
        assert.equal(snap.envIntensity, night ? 0.25 : 0.5);
        assert.equal(snap.backgroundIntensity, 1);
        assert.equal(snap.wet, 0);
        assert.equal(snap.overcast, preset === 'overcast' ? 1 : 0);
        assert.equal(snap.night, night);
        assert.equal(snap.preset, preset);
        near(snap.cloudStrength, night ? 0 : lookFor(dry.circuit).cloudShadow, `${slug} dry cloud`);
        const dryFog = { ...FOG_UNIFORMS.uFogParams.value };
        const dryHemi = dry.atmosphere.hemisphere.intensity;
        const drySun = dry.atmosphere.sunSprite?.material.color.r ?? 0;

        const wet = make(slug, { wet: true });
        wet.atmosphere.lightingSnapshot(snap);
        const look = lookFor(wet.circuit);
        assert.equal(snap.wet, 1);
        assert.equal(snap.overcast, 1);
        near(snap.sunScale, night ? 1 : WEATHER_WET.sunScale, `${slug} sunScale`, 1e-12);
        near(snap.shadowStrength, night ? 1 : WEATHER_WET.shadowStrength, `${slug} shadow`, 1e-12);
        // The overcast deck is the light source: no point-sun streak on a near-mirror wet road.
        near(snap.sunSpecular, night ? 1 : WEATHER_WET.sunSpecular, `${slug} sun specular`, 1e-12);
        near(snap.envIntensity, night ? 0.25 : WEATHER_WET.envIntensity, `${slug} IBL`);
        near(snap.backgroundIntensity, night ? 1 : WEATHER_WET.skyLevel, `${slug} sky level`);
        near(snap.cloudStrength, night ? 0 : WEATHER_WET.cloudShadow, `${slug} cloud`);
        near(wet.atmosphere.cloudShadow.uniforms.uCloudStrength.value, snap.cloudStrength, `${slug}: the shared uniform settles exactly`, 1e-12);
        const fog = FOG_UNIFORMS.uFogParams.value;
        near(fog.z / dryFog.z, night ? WEATHER_WET.nightFogDensity : WEATHER_WET.fogDensity, `${slug} fog density`, 1e-12);
        near(fog.w, night ? 0 : look.fog.sunScatter * WEATHER_WET.sunScatter, `${slug} sun scatter`, 1e-12);
        near(wet.atmosphere.hemisphere.intensity, night ? dryHemi : WEATHER_WET.hemisphere, `${slug} fill`);
        // Exposure: the overcast preset's scale, opened by the camera table's wet stops (day only).
        const scale = PRESETS[preset].exposureScale;
        near(wet.base / dry.base, night ? 1 : (WEATHER_WET.exposureScale / scale) * 2 ** WET_EV, `${slug} exposure`, 1e-12);
        assert.equal(WEATHER_WET.exposureEV, WET_EV, 'the picture opens by the camera table\'s wet stops');
        if (!night) {
            near(wet.atmosphere.sunSprite.material.color.r / drySun, WEATHER_WET.sunSprite / PRESETS[preset].sunSprite, `${slug} sun disc`, 1e-9);
            // Flat 6,500 K: the direct light loses its golden or cool cast.
            const hue = (c) => c.b / c.r;
            assert.ok(Math.abs(hue(snap.sunColor) - 1.07) < Math.abs(hue(wet.atmosphere.sunColor) - 1.07) + 1e-9, `${slug}: the wet sun is nearer 6,500 K`);
        } else {
            assert.equal(wet.atmosphere.moon.material.color.r, 0, 'no moon behind rain clouds');
        }
        lines.push(`${slug} exposure ×${(wet.base / dry.base).toFixed(2)}, fog ×${(fog.z / dryFog.z).toFixed(2)}`);
        dry.atmosphere.dispose();
        wet.atmosphere.dispose();
    }
    console.log(`    ${lines.join('; ')}`);
});

check('flag off (visualsV2 false) is exactly today: setWeather is refused, the fog, fill, exposure and snapshot stay dry, no far-depth patch', () => {
    for (const slug of Object.values(CIRCUITS)) {
        const off = make(slug, { visualsV2: false, wet: true });
        const reference = make(slug, { visualsV2: false });
        assert.equal(off.atmosphere.setWeather(true, { immediate: true }), false);
        assert.equal(off.atmosphere.weatherLit, false);
        assert.equal(off.base, reference.base, `${slug}: the exposure`);
        const fog = { ...FOG_UNIFORMS.uFogParams.value };
        off.atmosphere.update(1 / 60, POSITION);
        assert.deepEqual({ ...FOG_UNIFORMS.uFogParams.value }, fog, `${slug}: the fog`);
        const snap = off.atmosphere.lightingSnapshot(createLightingSnapshot());
        assert.equal(snap.wet, 0);
        assert.equal(snap.sunScale, 1);
        assert.equal(snap.sunSpecular, 1);
        assert.equal(off.atmosphere.hemisphere.intensity, PRESETS[lookFor(off.circuit).preset].hemisphere);
        for (const sprite of [off.atmosphere.sunSprite, off.atmosphere.moon]) {
            if (sprite) {
                assert.equal(sprite.material.onBeforeCompile.toString(), THREE.Material.prototype.onBeforeCompile.toString(), `${slug}: no patch`);
            }
        }
        off.atmosphere.dispose();
        reference.atmosphere.dispose();
    }
});

check('the far-depth sun and moon (P1): patched with visualsV2, never on R, one program key, the depth line inserted once', () => {
    const shader = { vertexShader: THREE.ShaderLib.sprite.vertexShader };
    assert.equal(shader.vertexShader.split('#include <logdepthbuf_vertex>').length, 2, 'three r180 sprite vertex anchor');
    for (const slug of ['monza', 'marina_bay']) {
        const on = make(slug);
        const sprite = on.atmosphere.sunSprite ?? on.atmosphere.moon;
        assert.equal(sprite.material.customProgramCacheKey(), 'padok-far-sprite');
        const patched = { vertexShader: shader.vertexShader };
        sprite.material.onBeforeCompile(patched);
        assert.equal(patched.vertexShader.split('gl_Position.z = gl_Position.w * ( 1.0 - 1e-6 );').length, 2);
        assert.ok(patched.vertexShader.indexOf('gl_Position.z = gl_Position.w') > patched.vertexShader.indexOf('gl_Position = projectionMatrix * mvPosition;'));
        const rescue = make(slug, { rescue: true });
        const rescued = rescue.atmosphere.sunSprite ?? rescue.atmosphere.moon;
        assert.notEqual(rescued.material.customProgramCacheKey(), 'padok-far-sprite', `${slug} R`);
        on.atmosphere.dispose();
        rescue.atmosphere.dispose();
    }
});

check('R (rescue) with the flag: the weather is uniforms only (the same snapshot and fog as other tiers), no program-bearing patch', () => {
    const r = make('monza', { rescue: true, wet: true });
    const h = make('monza', { wet: true });
    const a = r.atmosphere.lightingSnapshot(createLightingSnapshot());
    const b = h.atmosphere.lightingSnapshot(createLightingSnapshot());
    assert.deepEqual({ ...a, sunDir: null, sunColor: null, hemiSky: null, hemiGround: null, horizonColor: null, zenithColor: null, fogColor: null },
        { ...b, sunDir: null, sunColor: null, hemiSky: null, hemiGround: null, horizonColor: null, zenithColor: null, fogColor: null });
    assert.equal(r.base, h.base);
    r.atmosphere.dispose();
    h.atmosphere.dispose();
});

// ─── The ease (D9: frame paths only) ─────────────────────────────────────────

check('setWeather eases over 2 s on update() only, identically at 30, 60 and 144 Hz (smoothstep of a linear ramp), or at once', () => {
    const curves = new Map();
    for (const hz of [30, 60, 144]) {
        const rig = make('monza');
        assert.equal(rig.atmosphere.setWeather(true), true);
        assert.equal(rig.atmosphere.weather(), 0, 'nothing moves until a frame runs');
        const curve = [];
        for (let i = 0; i < 3 * hz; i++) {
            rig.atmosphere.update(1 / hz, POSITION);
            curve.push(rig.atmosphere.weather());
        }
        for (let i = 1; i < curve.length; i++) {
            assert.ok(curve[i] >= curve[i - 1], `${hz} Hz monotone`);
        }
        assert.equal(curve[2 * hz - 1], 1, `${hz} Hz: wet at 2 s`);
        assert.ok(curve[2 * hz - 2] < 1, `${hz} Hz: not before`);
        near(curve[hz - 1], 0.5, `${hz} Hz: half way at 1 s`, 1e-9);
        curves.set(hz, curve);
        // And back, from mid-ease.
        rig.atmosphere.setWeather(false);
        rig.atmosphere.update(1 / hz, POSITION);
        assert.ok(rig.atmosphere.weather() < 1);
        rig.atmosphere.dispose();
    }
    for (const t of [0.5, 1, 1.5]) {
        const values = [30, 60, 144].map((hz) => curves.get(hz)[Math.round(t * hz) - 1]);
        assert.ok(Math.max(...values) - Math.min(...values) < 1e-9, `the rates agree at ${t} s: ${values}`);
    }
    const now = make('monza');
    now.atmosphere.setWeather(true, { immediate: true });
    assert.equal(now.atmosphere.weather(), 1, 'immediate');
    now.atmosphere.dispose();
});

check("the eye's P0 compensation (P0's extra darkness D_lit − D_today) uses tunnelLight.js's ramp exactly (atmosphere inlines tunnelInside)", () => {
    const monaco = circuitFor('monaco');
    const lit = make('monaco');
    const plain = make('monaco');
    lit.atmosphere.setTunnelLit(true);
    // The lit darkness is tunnelLight.js's evBelowSun until calibrate-exposure --tunnel-lit measures one;
    // the eye compensates what P0 adds to today's tunnel (the default profile: onboard-broadcast → onboard).
    // Plus tunnelLight's eyeExtraEV (desktop): the near field the reference meter rejects.
    const extra = Math.max(0, (tunnelDarknessLitFor('monaco', 'onboard') ?? TUNNEL_LIGHT.evBelowSun) - tunnelDarknessFor('monaco', 'onboard')) + TUNNEL_LIGHT.eyeExtraEV[0];
    assert.ok(extra > 0.5 && extra < TUNNEL_LIGHT.evBelowSun + TUNNEL_LIGHT.eyeExtraEV[0], `P0 adds ${extra} EV over today's tunnel`);
    let worst = 0;
    for (let s = monaco.tunnel.from - 30; s <= monaco.tunnel.to + 30; s += 0.7) {
        lit.atmosphere.update(1 / 60, POSITION, false, 'eye', s);
        plain.atmosphere.update(1 / 60, POSITION, false, 'eye', s);
        const stops = Math.log2(lit.renderer.toneMappingExposure / plain.renderer.toneMappingExposure);
        worst = Math.max(worst, Math.abs(stops - extra * tunnelInside(s, monaco.tunnel)));
    }
    assert.ok(worst < 1e-9, `the inlined ramp differs by ${worst} EV`);
    lit.atmosphere.dispose();
    plain.atmosphere.dispose();
});

// ─── Cloud transmittance (for U-POST's lens model) ───────────────────────────

check('cloudTransmittance: 1 in hdri mode, at night and for a sun below 1°; otherwise the sheets\' own alpha along the sun ray, thicker in rain', () => {
    const rig = make('silverstone');
    const up = new THREE.Vector3(0, 1, 0);
    rig.atmosphere.update(1 / 60, POSITION);
    // Straight up the ray hits every sheet at its centre: uv = (0.5·repeat + offset).
    const data = rig.atmosphere.cloudTexture.image.data;
    const alphaAt = (u, v) => {
        const x = (u - Math.floor(u)) * 256 - 0.5;
        const y = (v - Math.floor(v)) * 256 - 0.5;
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const fx = x - x0;
        const fy = y - y0;
        const at = (xx, yy) => data[((((yy % 256) + 256) % 256) * 256 + (((xx % 256) + 256) % 256)) * 4 + 3];
        return ((at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy) / 255;
    };
    let expected = 1;
    for (const sheet of rig.atmosphere.group.children.filter((child) => child.isMesh)) {
        const map = sheet.material.map;
        expected *= 1 - Math.min(1, alphaAt(0.5 * map.repeat.x + map.offset.x, 0.5 * map.repeat.y + map.offset.y) * sheet.material.opacity);
    }
    near(rig.atmosphere.cloudTransmittance(up), expected, 'overhead', 1e-9);
    const out = new Float64Array(2);
    rig.atmosphere.cloudTransmittanceInto(up, out, 1);
    near(out[1], expected, 'the Into variant', 0);
    // Some sun direction under a cloud: rain makes it darker.
    let under = null;
    for (let a = 0; a < 360 && under === null; a += 3) {
        for (let e = 20; e < 80 && under === null; e += 5) {
            const dir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - e), THREE.MathUtils.degToRad(a));
            const t = rig.atmosphere.cloudTransmittance(dir);
            if (t < 0.85 && t > 0.05) {
                under = dir;
            }
        }
    }
    assert.ok(under !== null, 'a sun position under a cloud exists');
    const dry = rig.atmosphere.cloudTransmittance(under);
    rig.atmosphere.setWeather(true, { immediate: true });
    assert.ok(rig.atmosphere.cloudTransmittance(under) < dry, 'thicker in the rain');
    assert.equal(rig.atmosphere.cloudTransmittance(new THREE.Vector3(1, 0.01, 0).normalize()), 1, 'a sun below 1°: the ray misses the sheets');
    // 'hdri' mode: no sheets.
    const hdr = new THREE.DataTexture(new Float32Array(16 * 8 * 4).fill(0.5), 16, 8, THREE.RGBAFormat, THREE.FloatType);
    rig.atmosphere.sampleSky({ hdr });
    assert.equal(rig.atmosphere.skyMode(), 'hdri');
    assert.equal(rig.atmosphere.cloudTransmittance(up), 1, 'hdri');
    rig.atmosphere.dispose();
    const night = make('marina_bay');
    assert.equal(night.atmosphere.cloudTransmittance(up), 1, 'night');
    night.atmosphere.dispose();
});

check("weatherGrade: dry is the circuit's grade, wet is WET_GRADE (no golden warmth), the vignette stays", () => {
    const grade = lookFor(circuitFor('monza')).grade;
    assert.deepEqual(weatherGrade(grade, 0), { ...grade });
    const wet = weatherGrade(grade, 1);
    for (const [key, value] of Object.entries(WET_GRADE)) {
        if (Array.isArray(value)) {
            value.forEach((v, i) => near(wet[key][i], v, `${key}[${i}]`, 1e-12));
        } else {
            near(wet[key], value, key, 1e-12);
        }
    }
    assert.equal(wet.vignette, grade.vignette);
    const half = weatherGrade(grade, 0.5);
    near(half.sat, (grade.sat + WET_GRADE.sat) / 2, 'half way', 1e-12);
    assert.ok(WET_GRADE.warm[2] > WET_GRADE.warm[0], 'rain is cool, not golden');
});

// ─── Cost ────────────────────────────────────────────────────────────────────

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 4 });
    const leak = probeAllocations(self, 'leak');
    check(`the weather frame (the ease, the snapshot, the transmittance) allocates nothing on TurboFan (median ${clean.toFixed(2)} B/call; the leak control sees ${leak.toFixed(0)})`, () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `the weather frame allocates ${clean.toFixed(1)} B/call`);
    });
}

/**
 * @param {boolean} leak
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const renderer = { toneMappingExposure: 1 };
    const atmosphere = createAtmosphere({ renderer, scene: new THREE.Scene(), circuit: circuitFor('spa'), slug: 'spa', visualsV2: true });
    const position = new THREE.Vector3(0, 2, 0);
    const snapshot = createLightingSnapshot();
    const sunDir = new THREE.Vector3(0.2, 0.7, 0.3).normalize();
    const sink = new Float64Array(2);
    const kept = new Array(64).fill(null);
    const frameStage = () => {
        atmosphere.update(1 / 60, position, false, 'eye');
    };
    const lightStage = () => {
        sink[0] += atmosphere.lightingSnapshot(snapshot).wet;
    };
    const lensStage = () => {
        atmosphere.cloudTransmittanceInto(sunDir, sink, 1);
    };

    return (i) => {
        position.x = (i % 1000) * 0.5;
        if (i % 360 === 0) {
            atmosphere.setWeather((i / 360) % 2 < 1);
        }
        frameStage();
        lightStage();
        lensStage();
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

// ─── GPU (SwiftShader) ───────────────────────────────────────────────────────

const GPU_MODULE = `
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { record, finish, fail, attach } from '/padok-harness.js';
import { createAtmosphere, FOG_UNIFORMS } from '/game/atmosphere.js';
import { renderSkyCube, domeColors, domeBands, createSkyEnvironment } from '/game/weatherSky.js';
import { circuitFor } from '/game/circuits.js';

try {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 90;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
    const gl = renderer.getContext();
    const sources = [];
    const shaderSource = gl.shaderSource.bind(gl);
    gl.shaderSource = (shader, source) => { sources.push(source); shaderSource(shader, source); };
    const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const half = (h) => THREE.DataUtils.fromHalfFloat(h);
    const SIZE = 64;
    const readFace = (cube, face) => {
        const buffer = new Uint16Array(SIZE * SIZE * 4);
        renderer.readRenderTargetPixels(cube, 0, 0, SIZE, SIZE, buffer, face);
        return buffer;
    };
    const newCube = () => new THREE.WebGLCubeRenderTarget(SIZE, { type: THREE.HalfFloatType });

    // 1. The dome (Monza in the rain): no sun disc, the CIE ratio, the horizon against the fog.
    const monza = circuitFor('monza');
    const cube = newCube();
    const before = sources.length;
    const plan = renderSkyCube(renderer, cube, monza, { wet: true });
    record('Monza wet renders the dome', plan.mode === 'dome' && sources.slice(before).some((s) => s.includes('uHorizon')), plan.mode);
    let maxUpper = 0;
    let horizonSum = 0;
    let horizonN = 0;
    for (const face of [0, 1, 4, 5]) {
        const px = readFace(cube, face);
        for (let y = 0; y < SIZE; y++) {
            for (let x = 0; x < SIZE; x++) {
                const i = (y * SIZE + x) * 4;
                const l = luma(half(px[i]), half(px[i + 1]), half(px[i + 2]));
                // readPixels rows: elevation e sits at row (1 − tan e)/2·SIZE (atmosphere.averageCubeBand).
                const e = Math.atan(1 - (2 * (y + 0.5)) / SIZE) * 180 / Math.PI;
                if (e > 0) maxUpper = Math.max(maxUpper, l);
                if (Math.abs(e) < 1.2) { horizonSum += l; horizonN++; }
            }
        }
    }
    const top = readFace(cube, 2);
    const c = (SIZE / 2) * SIZE * 4 + (SIZE / 2) * 4;
    const zenith = luma(half(top[c]), half(top[c + 1]), half(top[c + 2]));
    const horizon = horizonSum / horizonN;
    record('no sun disc: nothing in the upper hemisphere is brighter than the zenith', maxUpper <= zenith * 1.02, 'max ' + maxUpper.toFixed(3) + ', zenith ' + zenith.toFixed(3));
    record('the CIE zenith/horizon ratio is 3', Math.abs(zenith / horizon - 3) < 0.15, (zenith / horizon).toFixed(3));
    const colours = domeColors(monza, { zenith: new THREE.Color(), horizon: new THREE.Color(), ground: new THREE.Color() });
    // domeBands (the CPU twin a weather switch uses) against this cube read back.
    const readBack = createAtmosphere({ renderer, scene: new THREE.Scene(), circuit: monza, slug: 'monza', cubeRT: cube });
    const twin = createAtmosphere({ renderer, scene: new THREE.Scene(), circuit: monza, slug: 'monza' });
    twin.sampleSky({ bands: domeBands(monza, SIZE, { horizon: new THREE.Color(), zenith: new THREE.Color() }) });
    const bandError = Math.max(
        Math.abs(twin.horizon.r / readBack.horizon.r - 1), Math.abs(twin.horizon.b / readBack.horizon.b - 1),
        Math.abs(twin.zenith.r / readBack.zenith.r - 1), Math.abs(twin.zenith.b / readBack.zenith.b - 1));
    record('domeBands matches the cube readback (no readback on a weather switch)', bandError < 0.01, (bandError * 100).toFixed(2) + '%');
    readBack.dispose();
    twin.dispose();
    record('the rendered zenith is the dome\\'s', Math.abs(zenith / luma(colours.zenith.r, colours.zenith.g, colours.zenith.b) - 1) < 0.03, zenith.toFixed(3));
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0xffffff, 100, 1000);
    const atmosphere = createAtmosphere({ renderer, scene, circuit: monza, slug: 'monza', cubeRT: cube, visualsV2: true, wet: true });
    const fog = FOG_UNIFORMS.uFogHorizon.value;
    // The band sampleSky reads (2–7°), shown at the rain's sky level: the fog must match it.
    let bandR = 0, bandG = 0, bandB = 0, bandN = 0;
    for (const face of [0, 1, 4, 5]) {
        const px = readFace(cube, face);
        for (let y = 0; y < SIZE; y++) {
            const e = Math.atan(1 - (2 * (y + 0.5)) / SIZE) * 180 / Math.PI;
            if (e < 2 || e > 7) continue;
            for (let x = 0; x < SIZE; x++) {
                const i = (y * SIZE + x) * 4;
                bandR += half(px[i]); bandG += half(px[i + 1]); bandB += half(px[i + 2]); bandN++;
            }
        }
    }
    const level = atmosphere.lightingSnapshot({ sunDir: new THREE.Vector3(), sunColor: new THREE.Color(), hemiSky: new THREE.Color(), hemiGround: new THREE.Color(), horizonColor: new THREE.Color(), zenithColor: new THREE.Color(), fogColor: new THREE.Color() }).backgroundIntensity;
    const shown = [bandR / bandN * level, bandG / bandN * level, bandB / bandN * level];
    const worst = Math.max(Math.abs(fog.x / shown[0] - 1), Math.abs(fog.y / shown[1] - 1), Math.abs(fog.z / shown[2] - 1));
    record('the fog colour is the shown horizon within 10%', worst < 0.1, 'worst channel ' + (worst * 100).toFixed(1) + '%');
    atmosphere.dispose();

    // 2. R: the overcast Preetham, never the dome's program.
    const r0 = sources.length;
    const rescuePlan = renderSkyCube(renderer, newCube(), monza, { wet: true, rescue: true });
    const rescueSources = sources.slice(r0);
    record('R renders the Preetham sky only', rescuePlan.mode === 'preetham' && !rescueSources.some((s) => s.includes('uHorizon')), rescueSources.length + ' new shader sources');

    // 3. Flag off: today's cube, bit for bit (Game's pre-wave Sky code, replicated).
    const legacyCube = newCube();
    renderSkyCube(renderer, legacyCube, monza, { legacy: true });
    const todayCube = newCube();
    const sky = new Sky();
    sky.scale.setScalar(10000);
    const u = sky.material.uniforms;
    u.turbidity.value = 6; u.rayleigh.value = 2.2; u.mieCoefficient.value = 0.005; u.mieDirectionalG.value = 0.8;
    u.sunPosition.value.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - monza.atmosphere.sunElevation), THREE.MathUtils.degToRad(monza.atmosphere.sunAzimuth));
    const skyScene = new THREE.Scene();
    skyScene.add(sky);
    new THREE.CubeCamera(1, 200000, todayCube).update(renderer, skyScene);
    let differ = 0;
    for (let face = 0; face < 6; face++) {
        const a = readFace(legacyCube, face);
        const b = readFace(todayCube, face);
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) differ++;
    }
    record('flag off renders the pre-wave cube bit for bit', differ === 0, differ + ' half-floats differ');

    // 4. The kept sky machinery (visualsV2, not R; weatherSky createSkyEnvironment).
    {
        const env = createSkyEnvironment(renderer);
        const setupCube = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
        renderSkyCube(renderer, setupCube, monza, { wet: false });
        // The setup PMREM through the kept generator: only its output stays allocated.
        const t0 = renderer.info.memory.textures;
        const setupEnv = env.fromCubemap(setupCube.texture);
        const kept = renderer.info.memory.textures - t0;
        record('the kept generator holds no ping-pong memory between uses (the PMREM output only)', kept === 1, kept + ' textures added');
        // Switches: prepare() links the sky ahead; the swap (render + PMREM) links nothing.
        let swapSources = 0;
        const plans = [];
        for (const wet of [true, false, true]) {
            const plan = await env.prepare(monza, { wet });
            plans.push(plan && plan.mode);
            const s0 = sources.length;
            env.render(setupCube, monza, { wet });
            env.fromCubemap(setupCube.texture).dispose();
            swapSources += sources.length - s0;
        }
        record('a prepared weather switch links no program on the swap (sky linked ahead, PMREM programs kept)', swapSources === 0 && plans.join() === 'dome,preetham,dome', swapSources + ' new shader sources; ' + plans.join());
        // The released ping-pong is re-allocated on its next use: the PMREM is a fresh generator's, bit for bit.
        const fresh = new THREE.PMREMGenerator(renderer);
        const a = fresh.fromCubemap(setupCube.texture);
        const b = env.fromCubemap(setupCube.texture);
        const pa = new Uint16Array(a.width * a.height * 4);
        const pb = new Uint16Array(b.width * b.height * 4);
        renderer.readRenderTargetPixels(a, 0, 0, a.width, a.height, pa);
        renderer.readRenderTargetPixels(b, 0, 0, b.width, b.height, pb);
        let differ = 0;
        for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) differ++;
        record('after a release the kept generator still renders the PMREM a fresh one does', differ === 0 && pa.some((v) => v !== 0), differ + ' half-floats differ');
        fresh.dispose();
        a.dispose();
        b.dispose();
        // A superseded prepare resolves null (Game drops that swap); the newer one resolves its plan.
        const first = env.prepare(monza, { wet: false });
        const second = env.prepare(monza, { wet: true });
        const results = [await first, await second];
        record('a superseded prepare resolves null, the newer one its plan', results[0] === null && results[1] !== null && results[1].mode === 'dome', String(results[0]) + ', ' + (results[1] && results[1].mode));
        setupEnv.dispose();
        setupCube.dispose();
        env.dispose();
    }

    // 4b. Desktop (keepSkies): warm() links and draws both skies behind the
    // loading screen; switches then link nothing and prepare() is ready at once.
    {
        const env = createSkyEnvironment(renderer, { keepSkies: true });
        const setupCube = new THREE.WebGLCubeRenderTarget(64, { type: THREE.HalfFloatType });
        renderSkyCube(renderer, setupCube, monza, { wet: false });
        env.fromCubemap(setupCube.texture).dispose();
        const s0 = sources.length;
        env.warm(monza);
        const warmed = sources.length - s0;
        const s1 = sources.length;
        const modes = [];
        for (const wet of [true, false, true]) {
            const plan = await env.prepare(monza, { wet });
            modes.push(plan && plan.mode);
            env.render(setupCube, monza, { wet });
            env.fromCubemap(setupCube.texture).dispose();
        }
        record('desktop (keepSkies): warm() links the skies once, switches link nothing', warmed > 0 && sources.length === s1 && modes.join() === 'dome,preetham,dome', warmed + ' sources at warm(), ' + (sources.length - s1) + ' on the switches; ' + modes.join());
        setupCube.dispose();
        env.dispose();
    }

    // 5. A ridge at 1800 m hides a low far-depth sun; the pre-wave sprite at 1500 m draws over it.
    const low = { ...monza, atmosphere: { ...monza.atmosphere, sunElevation: 3, sunAzimuth: 0 } };
    const shoot = (visualsV2, ridge) => {
        const s = new THREE.Scene();
        s.background = new THREE.Color(0.2, 0.3, 0.5);
        const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.045, 2200);
        const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(87), 0);
        camera.lookAt(sunDir);
        camera.updateMatrixWorld();
        const a = createAtmosphere({ renderer, scene: s, circuit: low, slug: 'monza', visualsV2 });
        for (const sheet of a.group.children) if (sheet.isMesh) sheet.visible = false;
        a.update(1 / 60, camera.position);
        if (ridge) {
            // A hill 1800 m away along the sun's azimuth, its crest 6° up: above the 3° sun.
            const box = new THREE.Mesh(new THREE.BoxGeometry(900, 2 * 1800 * Math.tan(6 * Math.PI / 180), 60), new THREE.MeshBasicMaterial({ color: 0x0b1a0b, fog: false }));
            box.position.copy(new THREE.Vector3(sunDir.x, 0, sunDir.z).normalize().multiplyScalar(1800));
            box.lookAt(0, 0, 0);
            s.add(box);
        }
        const target = new THREE.WebGLRenderTarget(160, 90, { type: THREE.HalfFloatType, depthBuffer: true });
        renderer.setRenderTarget(target);
        renderer.render(s, camera);
        renderer.setRenderTarget(null);
        const p = sunDir.clone().multiplyScalar(1500).project(camera);
        const x = Math.round((p.x * 0.5 + 0.5) * 160 - 0.5);
        const y = Math.round((p.y * 0.5 + 0.5) * 90 - 0.5);
        const px = new Uint16Array(4);
        renderer.readRenderTargetPixels(target, x, y, 1, 1, px);
        const all = new Uint16Array(160 * 90 * 4);
        renderer.readRenderTargetPixels(target, 0, 0, 160, 90, all);
        a.dispose();
        target.dispose();
        return { l: luma(half(px[0]), half(px[1]), half(px[2])), all };
    };
    const farRidge = shoot(true, true);
    const oldRidge = shoot(false, true);
    const farSky = shoot(true, false);
    record('far depth: the ridge at 1800 m hides the disc', farRidge.l < 0.05, 'luma ' + farRidge.l.toFixed(3));
    record('pre-wave: the 1500 m disc draws over the same ridge (the bug P1 fixes)', oldRidge.l > 0.5, 'luma ' + oldRidge.l.toFixed(3));
    record('far depth: with no ridge the disc still draws against the sky', farSky.l > 0.5, 'luma ' + farSky.l.toFixed(3));
    // Evidence: pre-wave | far depth | far depth without the ridge (rows flipped to top-first).
    const image = new Uint8Array(480 * 90 * 4);
    [oldRidge, farRidge, farSky].forEach((shot, k) => {
        for (let y = 0; y < 90; y++) {
            for (let x = 0; x < 160; x++) {
                const o = ((89 - y) * 480 + k * 160 + x) * 4;
                for (let ch = 0; ch < 3; ch++) {
                    image[o + ch] = Math.round(255 * Math.min(1, Math.max(0, half(shot.all[(y * 160 + x) * 4 + ch]))) ** (1 / 2.2));
                }
                image[o + 3] = 255;
            }
        }
    });
    attach('ridge.rgba', image);
    renderer.dispose();
} catch (error) {
    fail(error);
}
finish();
`;

// SwiftShader under a loaded CPU (Blender, other suites) needs far more than the 180 s default.
const gpu = await runGpuHarness({ name: 'weather sky', module: GPU_MODULE, minChecks: 16, timeoutMs: 900_000 });
// --evidence <dir>: the ridge frames as a PNG (pre-wave | far depth | far depth, no ridge).
const evidenceAt = process.argv.indexOf('--evidence');
if (evidenceAt >= 0 && gpu.attachments['ridge.rgba']) {
    const out = process.argv[evidenceAt + 1];
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'weather-sky-ridge.png'), encodePng(480, 90, gpu.attachments['ridge.rgba']));
    console.log(`  evidence: ${join(out, 'weather-sky-ridge.png')}`);
}

console.log(`\nWeather sky: ${checks + gpu.passed} checks passed${gpu.skipped ? ' (GPU skipped)' : ''}.`);
