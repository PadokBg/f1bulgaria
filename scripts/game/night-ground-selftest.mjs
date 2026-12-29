/**
 * Step 7 W1 (ENV-C): the night ground, the phone's day sky and terrain fill,
 * the star flags and the verge bushes.
 *
 *   node scripts/game/night-ground-selftest.mjs
 *
 * - Night pack (C1.1): the terrain's and the verge's vertex colours fall off
 *   with the distance from the asphalt edge (terrain.js NIGHT_GROUND, one
 *   curve for every tier and flag state); verge and terrain meet without a
 *   step; the verge mesh.js really builds carries the falloff per vertex;
 *   the pre-wave road (flag off, rescue) is lifted to the v2 road's floodlit
 *   level (NIGHT_ROAD_GAIN); day circuits are untouched; the night street
 *   circuits' ground is the city's grey by the road (W6.1); the desert sand
 *   and Losail's gravel read pale beige on screen, not mustard, and no
 *   brighter than the track (step 7 W6 N1).
 * - Stars (circuits.js atmosphere.stars): none over Vegas, Yas Marina,
 *   Marina Bay and Jeddah, half over Bahrain and Losail, day circuits none.
 * - Wiring (the last check): mesh.js applies the road gain, Game.js reads
 *   the stars and hands the phone terrain its fill. It fails until the
 *   patches in step7/w1/patches/ENV-C-mesh.js.md (patch 2) and
 *   ENV-C-Game.js.md are applied.
 * - Phone by day (W1.7, atmosphere.js PHONE_SKY): the drawn sky (background,
 *   fog colours) is dimmer than the desktop's at its calibrated level, the
 *   light it gives is not; overcast circuits keep the full sky; the
 *   terrain's sky fill is its emissive, pinned to the sampled sky and the
 *   calibration, none at night, none off lowPower, lower in the rain, and
 *   the weather frame that writes it allocates nothing.
 * - Verge bushes (W1.6): beyond the barrier line (≥ half + 12 m and ≥ the
 *   wall + 3 m), the near forest's own material and shadow material (no
 *   program of their own).
 * All of it is build-time data or uniforms: no material gains a map, a
 * define or a patch key.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { ENV_INTENSITY, FOG_UNIFORMS, PHONE_SKY, PRESETS, WEATHER_WET, createAtmosphere, createLightingSnapshot } from '../../resources/js/game/atmosphere.js';
import { CIRCUITS, circuitFor } from '../../resources/js/game/circuits.js';
import { NIGHT_FLOOD, nightFlood } from '../../resources/js/game/nightFlood.js';
import {
    NIGHT_GROUND,
    NIGHT_GROUND_LIT,
    NIGHT_GROUND_START,
    NIGHT_ROAD_GAIN,
    buildTerrain,
    createTerrainSampler,
    fadeVergeForNight,
    nightGroundCurve,
    nightGroundFade,
    nightRoadGain,
} from '../../resources/js/game/terrain.js';
import { surfaceLookFor } from '../../resources/js/game/surfaceLooks.js';
import { applySurfaceShaders } from '../../resources/js/game/surfaceShader.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { buildVegetation } from '../../resources/js/game/vegetation.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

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
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const NIGHT_SLUGS = Object.keys(CIRCUITS).filter((slug) => CIRCUITS[slug].atmosphere.night === true);
const DESKTOP_HIGH = { adaptive: false, postFx: true, shadows: 'high', csmQuality: 'high', ao: false };
const RESCUE = { adaptive: false, postFx: false, shadows: 'off', csmQuality: 'low', ao: false, particles: 0.25, dpr: 1 };

/** @type {Map<string, {circuit: object, track: object}>} */
const tracks = new Map();
function trackFor(slug) {
    if (!tracks.has(slug)) {
        const data = JSON.parse(readFileSync(`public/game-tracks/${slug}.json`, 'utf8'));
        const circuit = circuitFor(slug);
        tracks.set(slug, { circuit, track: prepareTrack(data, circuit) });
    }
    return tracks.get(slug);
}

/**
 * Mean vertex-colour luma of the terrain in bands of edge distance (metres beyond the asphalt edge).
 *
 * @returns {{bands: Map<number, number>, layer: object, sampler: object}}
 */
function terrainBands(slug, options) {
    const { circuit, track } = trackFor(slug);
    const sampler = createTerrainSampler(track, circuit, options);
    const layer = buildTerrain(track, circuit, sampler, options);
    const position = layer.mesh.geometry.getAttribute('position');
    const color = layer.mesh.geometry.getAttribute('color');
    const sums = new Map();
    for (let v = 0; v < position.count; v++) {
        const edge = sampler.edgeDistAt(position.getX(v), position.getZ(v));
        const band = edge < 15 ? 10 : edge < 40 ? 30 : edge < 80 ? 60 : edge < 200 ? 120 : 400;
        const entry = sums.get(band) ?? [0, 0];
        entry[0] += luma(color.getX(v), color.getY(v), color.getZ(v));
        entry[1]++;
        sums.set(band, entry);
    }
    const bands = new Map([...sums].map(([band, [sum, n]]) => [band, sum / n]));
    return { bands, layer, sampler };
}

// ─── Night ground (C1.1) ────────────────────────────────────────────────────

check('the night falloff: full light only by the road, monotonic, the floor far out', () => {
    for (const curve of [NIGHT_GROUND, NIGHT_GROUND_LIT.open, NIGHT_GROUND_LIT.street]) {
        let previous = Infinity;
        for (let e = -20; e <= 600; e += 0.5) {
            const value = nightGroundFade(e, curve);
            assert.ok(value <= previous + 1e-12, `monotonic at ${e} m`);
            assert.ok(value >= curve.floor - 1e-12 && value <= 1, `0..1 at ${e} m`);
            previous = value;
        }
        near(nightGroundFade(1e4, curve), curve.floor, 'the floor');
        near(nightGroundFade(10, curve), Math.min(1, curve.at10), 'at10 is the value 10 m out');
    }
    // Linear-light budgets that keep the measured acceptance (track ≥ ground at 30 m, ground at 60 m ≤ ½ the
    // track's luma, both flag states, desktop and phone: W1 ENV-C fix, step7/w1/env-c-fix/acceptance.txt).
    assert.ok(nightGroundFade(30, NIGHT_GROUND) <= 0.2 && nightGroundFade(60, NIGHT_GROUND) <= 0.06, 'the measured budget');
    // Beside the v2 road (W7N): 40 to 60 m of lit land that falls off softly, dark only far behind it.
    for (const curve of Object.values(NIGHT_GROUND_LIT)) {
        assert.ok(nightGroundFade(40, curve) >= 0.3 && nightGroundFade(60, curve) >= 0.2, 'lit 40 to 60 m out');
        assert.ok(nightGroundFade(40, curve) <= 0.65 * nightGroundFade(10, curve) && nightGroundFade(150, curve) <= 0.2, 'and dark far behind');
    }
});

check('nightGroundCurve: null by day, at night the lit curve beside the v2 road and the dark one beside the pre-wave road, on every tier; nightRoadGain lifts only the pre-wave road at night', () => {
    const v2Desk = { visualsV2: true, quality: DESKTOP_HIGH };
    const v2Phone = { visualsV2: true, lowPower: true, quality: { adaptive: false } };
    const offDesk = { visualsV2: false, quality: DESKTOP_HIGH };
    const offPhone = { visualsV2: false, lowPower: true, quality: { adaptive: false } };
    const rescueV2 = { visualsV2: true, quality: RESCUE };
    assert.equal(nightGroundCurve(circuitFor('monza'), v2Desk), null);
    for (const options of [v2Desk, v2Phone, offDesk, offPhone, rescueV2]) {
        const lit = options === v2Desk || options === v2Phone;
        assert.equal(nightGroundCurve(circuitFor('vegas'), options), lit ? NIGHT_GROUND_LIT.street : NIGHT_GROUND);
        assert.equal(nightGroundCurve(circuitFor('losail'), options), lit ? NIGHT_GROUND_LIT.open : NIGHT_GROUND);
        assert.equal(nightRoadGain(circuitFor('monza'), options), 1, 'by day the road keeps its colour');
    }
    // The v2 road (mesh.js phase 3: the flag on, not rescue) has its own level; the pre-wave road is lifted.
    assert.equal(nightRoadGain(circuitFor('vegas'), v2Desk), 1);
    assert.equal(nightRoadGain(circuitFor('losail'), v2Phone), 1);
    assert.equal(nightRoadGain(circuitFor('vegas'), offDesk), NIGHT_ROAD_GAIN);
    assert.equal(nightRoadGain(circuitFor('yas_marina'), offPhone), NIGHT_ROAD_GAIN);
    assert.equal(nightRoadGain(circuitFor('losail'), rescueV2), NIGHT_ROAD_GAIN, 'rescue draws the pre-wave road');
    // Measured (W1 ENV-C fix): ×3 left the ground 15 m out brighter than the track at Losail and Yas Marina;
    // ×4 reads at the v2 road's level. Re-shoot the night acceptance before moving it.
    assert.ok(NIGHT_ROAD_GAIN >= 3.5 && NIGHT_ROAD_GAIN <= 4.5, `NIGHT_ROAD_GAIN ${NIGHT_ROAD_GAIN}: the calibrated gain`);
});

check('night terrain: dark beyond the floodlit band on every night circuit, desktop and phone, both flag states; day circuits untouched', () => {
    const lines = [];
    for (const slug of NIGHT_SLUGS) {
        for (const options of [
            { lowPower: false, quality: DESKTOP_HIGH, visualsV2: true },
            { lowPower: true, quality: { adaptive: false }, visualsV2: false },
        ]) {
            const curve = nightGroundCurve(circuitFor(slug), options);
            const night = terrainBands(slug, options);
            // The reference is the circuit's own palette in full light (by day the land by the road wears the verge's or
            // the city's colour, step 7 W6, so a day build is no reference for the night's).
            const { r, g, b } = night.sampler.meanColor;
            const ratio = (band) => night.bands.get(band) / luma(r, g, b);
            // The street circuits' urban grey changes the hue by the road; the bands are a luma ratio either way.
            const tolerance = circuitFor(slug).streetWalls ? 1.6 : 1.15;
            assert.ok(ratio(30) <= nightGroundFade(20, curve) * tolerance, `${slug} 30 m band ${ratio(30).toFixed(3)}`);
            assert.ok(ratio(60) <= nightGroundFade(45, curve) * tolerance, `${slug} 60 m band ${ratio(60).toFixed(3)}`);
            assert.ok(ratio(400) <= curve.floor * tolerance + 1e-6, `${slug} far: the floor (${ratio(400).toFixed(4)})`);
            lines.push(`${slug}/${options.lowPower ? 'phone' : 'desk'} ×${ratio(30).toFixed(2)}@30 ×${ratio(60).toFixed(3)}@60`);
            night.layer.dispose();
        }
    }
    // A day circuit builds no night curve, so its colours are the palette's (mean over the field ≈ the sampler's mean).
    // Silverstone: no filled forest, whose dark floor (step 7 W6) lies under the palette.
    const day = terrainBands('silverstone', { lowPower: true, quality: { adaptive: false } });
    const colour = day.layer.mesh.geometry.getAttribute('color');
    let r = 0;
    for (let v = 0; v < colour.count; v++) {
        r += colour.getX(v);
    }
    assert.ok(Math.abs(r / colour.count - day.sampler.meanColor.r) < 0.02 * Math.max(0.05, day.sampler.meanColor.r) + 0.004, 'Silverstone keeps its palette');
    day.layer.dispose();
    console.log(`    ${lines.join('; ')}`);
});

check('night street circuits: the ground by the road is the city\'s grey (W6.1), the circuit\'s own ground further out', () => {
    for (const slug of ['vegas', 'jeddah', 'marina_bay']) {
        assert.equal(circuitFor(slug).streetWalls, true);
        const { circuit, track } = trackFor(slug);
        const options = { lowPower: true, quality: { adaptive: false } };
        const sampler = createTerrainSampler(track, circuit, options);
        const layer = buildTerrain(track, circuit, sampler, options);
        const position = layer.mesh.geometry.getAttribute('position');
        const color = layer.mesh.geometry.getAttribute('color');
        let nearChroma = 0;
        let nearCount = 0;
        for (let v = 0; v < position.count; v++) {
            const edge = sampler.edgeDistAt(position.getX(v), position.getZ(v));
            if (edge < 5) {
                const r = color.getX(v);
                const b = color.getZ(v);
                nearChroma += (r - b) / Math.max(1e-6, r + b);
                nearCount++;
            }
        }
        assert.ok(nearCount > 0 && nearChroma / nearCount < 0.12, `${slug}: grey by the road (${(nearChroma / nearCount).toFixed(3)})`);
        layer.dispose();
    }
});

/**
 * The pixel (sRGB, 0..255) of light that reaches the camera: the circuit's grade (desktop), the exposure and Khronos
 * Neutral, as postfx.js and three r180 apply them. For colours under the curve's shoulder.
 *
 * @param {string} slug
 * @param {number[]} light  Linear
 * @param {boolean} lowPower
 * @returns {number[]}
 */
function developed(slug, light, lowPower) {
    const { atmosphere, look } = circuitFor(slug);
    let pixel = light;
    if (!lowPower) {
        const { contrast, sat, warm, lift } = look.grade;
        pixel = pixel.map((v) => Math.max(0.18 + (v - 0.18) * contrast, 0));
        const mean = luma(...pixel);
        pixel = pixel.map((v, c) => (mean + (v - mean) * sat) * warm[c] + lift[c] * (1 - mean));
    }
    pixel = pixel.map((v) => v * atmosphere.exposure * PRESETS.night.exposureScale);
    const low = Math.min(...pixel);
    const toe = low < 0.08 ? low - 6.25 * low * low : 0.04;

    return new THREE.Color(...pixel.map((v) => Math.max(0, v - toe))).convertLinearToSRGB().toArray().map((v) => v * 255);
}

/**
 * The pixel of flat ground of one colour, `edge` metres beyond the asphalt, under a night circuit's floodlight, its
 * hemisphere fill and (desktop) the night sky's map, with the falloff.
 *
 * @param {string} slug
 * @param {THREE.Color} colour
 * @param {number} edge
 * @param {boolean} lowPower
 * @returns {number[]}
 */
function floodlitPixel(slug, colour, edge, lowPower, curve = NIGHT_GROUND) {
    const { atmosphere } = circuitFor(slug);
    const night = PRESETS.night;
    const sun = new THREE.Color(atmosphere.sunColor).multiplyScalar(atmosphere.sunIntensity * Math.sin(THREE.MathUtils.degToRad(atmosphere.sunElevation)));
    const sky = new THREE.Color(night.hemisphereSky).multiplyScalar(night.hemisphere);
    const light = sun.add(sky).multiplyScalar(1 / Math.PI);
    if (!lowPower) {
        // The night cube averages 0.088 (Sky.js at −12°).
        light.addScalar(0.088 * ENV_INTENSITY.night);
    }

    return developed(slug, colour.clone().multiply(light).multiplyScalar(nightGroundFade(edge, curve)).toArray(), lowPower);
}

check('the desert sand reads pale beige under the floodlights, on phones and desktop, and no brighter than the track (W6 N1)', () => {
    const mixOf = (base, accent) => new THREE.Color(base).lerp(new THREE.Color(accent), 0.5);
    const linear = ([r, g, b]) => new THREE.Color(r / 255, g / 255, b / 255).convertSRGBToLinear();
    // The model against a stored frame: Losail's old sand on a phone, sRGB 57,43,7 (4,184 m, TV, 18.11.2026).
    const old = floodlitPixel('losail', mixOf(0xb0925c, 0xc2a674), 14, true);
    [57, 43, 7].forEach((value, c) => assert.ok(Math.abs(old[c] - value) <= 6, `the old sand comes back as ${old.map(Math.round)}`));
    const lines = [];
    for (const slug of ['bahrain', 'losail', 'yas_marina']) {
        const { base, accent } = circuitFor(slug).terrain;
        for (const lowPower of [false, true]) {
            for (const edge of [13, 20]) {
                const pixel = floodlitPixel(slug, mixOf(base, accent), edge, lowPower);
                const saturation = 1 - Math.min(...pixel) / Math.max(...pixel);
                assert.ok(saturation <= 0.35, `${slug} ${lowPower ? 'phone' : 'desktop'}, ${edge} m: sRGB ${pixel.map(Math.round)}, saturation ${saturation.toFixed(2)}`);
                lines.push(`${slug}/${lowPower ? 'phone' : 'desk'} ${edge} m ${pixel.map(Math.round)}`);
            }
            const { r, g, b } = linear(floodlitPixel(slug, mixOf(base, accent), 15, lowPower));
            // The floodlit road's darkest stored reading (visual audit A, 21.12.2026: Y 0.026–0.034).
            assert.ok(luma(r, g, b) <= 0.026, `${slug}: 15 m out the sand reads Y ${luma(r, g, b).toFixed(4)}, the track 0.026`);
            // The lit curve beside the v2 road (Y 0.08 to 0.13): a dark post before the sand stays under the meter's step of 0.1.
            const lit = linear(floodlitPixel(slug, mixOf(base, accent), 10, lowPower, NIGHT_GROUND_LIT.open));
            assert.ok(luma(lit.r, lit.g, lit.b) <= 0.09, `${slug}: 10 m out the lit sand reads Y ${luma(lit.r, lit.g, lit.b).toFixed(4)}`);
        }
    }
    console.log(`    ${lines.join('; ')}`);
});

check('Losail\'s gravel traps read like the sand beside them, not like a lamp (W6 N1, gravelTint)', () => {
    // The traps lie by the lamps. Their light comes from the same frame, where the photo untinted (its mean 0x969182,
    // ground-textures-selftest) reads sRGB 104,102,93: Y 0.133, the road beside it 0.015.
    const { atmosphere, gravelTint } = circuitFor('losail');
    const photo = new THREE.Color(0x969182).toArray();
    const light = new THREE.Color(0x68665d).toArray().map((v, c) => (v + 0.04) / (atmosphere.exposure * PRESETS.night.exposureScale) / photo[c]);
    const tint = new THREE.Color(gravelTint).toArray();
    for (const lowPower of [false, true]) {
        const pixel = developed('losail', light.map((v, c) => v * photo[c] * tint[c]), lowPower);
        const { r, g, b } = new THREE.Color(...pixel.map((v) => v / 255)).convertSRGBToLinear();
        const where = `${lowPower ? 'phone' : 'desktop'}: sRGB ${pixel.map(Math.round)}`;
        assert.ok(1 - Math.min(...pixel) / Math.max(...pixel) <= 0.35, `coloured, ${where}`);
        assert.ok(luma(r, g, b) >= 0.018 && luma(r, g, b) <= 0.035, `Y ${luma(r, g, b).toFixed(4)}, ${where}`);
    }
});

check('the verge (mesh.js ribbon) takes the same falloff, and meets the terrain where its skirt ends without a step', () => {
    // mesh.js (ENV-A) owns the verge's widths; read them from its source so a change there fails here, not on screen.
    const meshSource = readFileSync(fileURLToPath(new URL('../../resources/js/game/mesh.js', import.meta.url)), 'utf8');
    const constant = (pattern, name) => {
        const match = meshSource.match(pattern);
        assert.ok(match, `mesh.js ${name} not found: re-check terrain.js NIGHT_GROUND_START against the verge's widths`);
        return match.slice(1).reduce((sum, value) => sum + Number(value), 0);
    };
    const runoffSkirtEnd = constant(/RUNOFF_WIDTH = ([\d.]+);[\s\S]*?SKIRT_WIDTH = ([\d.]+);/, 'RUNOFF_WIDTH/SKIRT_WIDTH');
    const ribbons = [
        // The full verge: the asphalt edge, the shoulder, the run-off edge and the buried skirt.
        { name: 'verge', stations: [0, 0.35, runoffSkirtEnd - 5, runoffSkirtEnd], start: NIGHT_GROUND_START.verge },
    ];
    if (/const STREET_VERGE = /.test(meshSource)) {
        const streetSkirtEnd = constant(/const STREET_VERGE = \{ flat: ([\d.]+), skirt: ([\d.]+)/, 'STREET_VERGE');
        // The short street verge (streetWalls circuits): flat to the wall's foot, then its skirt.
        ribbons.push({ name: 'street verge', stations: [0, 0.35, streetSkirtEnd - 2, streetSkirtEnd], start: NIGHT_GROUND_START.street });
    }
    const half = 6;
    for (const { name, stations, start } of ribbons) {
        // The terrain is clamped to its start value nearer the road; the verge must reach at least that far.
        assert.ok(start <= stations[stations.length - 1], `${name}: the terrain starts (${start} m) inside the verge (${stations[stations.length - 1]} m)`);
        const geometry = new THREE.BufferGeometry();
        const n = stations.length * 2;
        geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
        geometry.setAttribute('aLateral', new THREE.BufferAttribute(new Float32Array(stations.flatMap((e) => [half + e, -(half + e)])), 1));
        geometry.setAttribute('aHalfWidth', new THREE.BufferAttribute(new Float32Array(n).fill(half), 1));
        for (const curve of [NIGHT_GROUND, NIGHT_GROUND_LIT.open, NIGHT_GROUND_LIT.street]) {
            const copy = geometry.clone();
            fadeVergeForNight(copy, curve);
            const color = copy.getAttribute('color');
            for (let s = 0; s < stations.length; s++) {
                near(color.getX(s * 2), nightGroundFade(stations[s], curve), `${name} station ${stations[s]} m`, 1e-6);
                near(color.getY(s * 2 + 1), nightGroundFade(stations[s], curve), `${name} mirrored station ${stations[s]} m`, 1e-6);
            }
            // The terrain shows from the skirt's end: the same value there (terrain.js clamps at `start`).
            const end = stations[stations.length - 1];
            near(color.getX(6), nightGroundFade(Math.max(end, start), curve), `${name}: verge and terrain meet`, 1e-6);
            assert.ok(color.getX(0) <= 1 && color.getX(0) > color.getX(6), `${name}: brightest at the asphalt`);
        }
    }
});

// ─── Stars ──────────────────────────────────────────────────────────────────

check('stars: none over a floodlit circuit (the speed blur drew them as white ticks), no field by day', () => {
    const expected = { vegas: 0, yas_marina: 0, marina_bay: 0, jeddah: 0, bahrain: 0, losail: 0 };
    for (const [slug, circuit] of Object.entries(CIRCUITS)) {
        const stars = circuit.atmosphere.stars;
        if (circuit.atmosphere.night === true) {
            assert.equal(stars, expected[slug], `${slug} stars`);
        } else {
            assert.equal(stars, undefined, `${slug}: a day circuit has no star field`);
        }
    }
});

// ─── Phone by day (W1.7) ────────────────────────────────────────────────────

function makeAtmosphere(slug, { lowPower = true, visualsV2 = true, wet = false } = {}) {
    const renderer = { toneMappingExposure: 1 };
    const scene = new THREE.Scene();
    const hemisphere = new THREE.HemisphereLight();
    const atmosphere = createAtmosphere({ renderer, scene, circuit: circuitFor(slug), slug, lowPower, visualsV2, wet, hemisphere });
    return { atmosphere, scene, hemisphere };
}

check('phone by day: the drawn sky (background, fog) is scaled, the light it gives is not; desktop, overcast and night are unchanged', () => {
    // The correction exists and keeps its calibration: the phone's procedural cube read near-white against the
    // desktop photograph (W1 ENV-C acceptance.txt). 1 would be no W1.7 sky change at all.
    assert.ok(PHONE_SKY.skyLevel >= 0.4 && PHONE_SKY.skyLevel <= 0.7, `PHONE_SKY.skyLevel ${PHONE_SKY.skyLevel}: the calibrated phone sky`);
    for (const slug of ['red_bull_ring', 'monza']) {
        const phone = makeAtmosphere(slug);
        const horizon = phone.atmosphere.horizon.clone();
        near(phone.scene.backgroundIntensity, PHONE_SKY.skyLevel, `${slug} background`);
        near(FOG_UNIFORMS.uFogHorizon.value.y, horizon.g * PHONE_SKY.skyLevel, `${slug} fog horizon`, 1e-9);
        const phoneHemi = phone.hemisphere.color.clone();
        const desk = makeAtmosphere(slug, { lowPower: false });
        near(desk.scene.backgroundIntensity, 1, `${slug} desktop background`);
        assert.ok(phone.scene.backgroundIntensity < desk.scene.backgroundIntensity, `${slug}: the phone draws a dimmer day sky than the desktop`);
        near(FOG_UNIFORMS.uFogHorizon.value.y, desk.atmosphere.horizon.g, `${slug} desktop fog`, 1e-9);
        assert.ok(Math.abs(phoneHemi.g - desk.hemisphere.color.g) < 1e-9, `${slug}: the hemisphere fill keeps the sampled sky`);
        desk.atmosphere.dispose();
        // Full rain: the overcast dome already reads at the desktop's level, so the phone's correction eases out.
        phone.atmosphere.setWeather(true, { immediate: true });
        const wet = phone.atmosphere.lightingSnapshot(createLightingSnapshot());
        near(FOG_UNIFORMS.uFogHorizon.value.y, phone.atmosphere.horizon.g, `${slug} wet: the fog at the sky's own level`, 1e-9);
        near(wet.fogColor.g, phone.atmosphere.horizon.g, `${slug} wet: the snapshot's fog`, 1e-9);
        const deskWet = makeAtmosphere(slug, { lowPower: false });
        deskWet.atmosphere.setWeather(true, { immediate: true });
        const deskSnap = deskWet.atmosphere.lightingSnapshot(createLightingSnapshot());
        assert.ok(wet.backgroundIntensity < 1, `${slug} wet: the rain dims the background (${wet.backgroundIntensity})`);
        near(wet.backgroundIntensity, deskSnap.backgroundIntensity, `${slug} wet: the background at the desktop's rain level`, 1e-9);
        deskWet.atmosphere.dispose();
        phone.atmosphere.dispose();
    }
    // The overcast preset's grey dome already reads under the desktop's (Spa phone sky luma 208 against 241):
    // the dry correction would only darken it further, in both flag states (v2 off keeps this initial level).
    for (const slug of ['spa', 'shanghai']) {
        assert.equal(circuitFor(slug).look.preset, 'overcast', `${slug} is an overcast circuit`);
        for (const visualsV2 of [false, true]) {
            const phone = makeAtmosphere(slug, { visualsV2 });
            near(phone.scene.backgroundIntensity, 1, `${slug} (v2 ${visualsV2}) phone background`);
            near(FOG_UNIFORMS.uFogHorizon.value.y, phone.atmosphere.horizon.g, `${slug} (v2 ${visualsV2}): the fog at the sky's own level`, 1e-9);
            near(phone.atmosphere.lightingSnapshot(createLightingSnapshot()).backgroundIntensity, 1, `${slug} (v2 ${visualsV2}) snapshot background`);
            phone.atmosphere.dispose();
        }
    }
    const night = makeAtmosphere('vegas');
    near(night.scene.backgroundIntensity, 1, 'night sky');
    night.atmosphere.dispose();
});

check('phone terrain fill: emissive = mean albedo × cosine-weighted sky × env × calibration by day; 0 at night; a no-op off lowPower or on a material without emissive; lower in the rain', () => {
    // The calibration W1 measured (phone/desktop terrain 0.93–1.06 on the same frames, RBR and Monza,
    // w1/env-c/acceptance.txt): re-shoot that table before moving it.
    assert.ok(Math.abs(PHONE_SKY.terrainFill - 1) <= 0.15, `PHONE_SKY.terrainFill ${PHONE_SKY.terrainFill}: the calibrated fill`);
    const albedo = new THREE.Color(0.2, 0.3, 0.1);
    for (const slug of ['red_bull_ring', 'monza']) {
        const phone = makeAtmosphere(slug);
        const material = new THREE.MeshLambertMaterial();
        phone.atmosphere.setTerrainFill(material, albedo);
        assert.ok(material.emissive.g > 0, `${slug}: the fill is on`);
        const h = phone.atmosphere.horizon;
        // horizon/zenith here include the authored fog blend; the fill reads the raw samples, so only bound it.
        assert.ok(material.emissive.g <= albedo.g * Math.max(h.g, phone.atmosphere.zenith.g) * 4 * ENV_INTENSITY.day * PHONE_SKY.terrainFill + 1e-9, `${slug}: bounded by the sky`);
        assert.equal(material.emissiveMap, null, 'no map: the program is unchanged');
        // A known sample (the phone's cube bands): the fill is the albedo × the cosine-weighted sky
        // (¼ the horizon band, ¾ the zenith band) × the day environment intensity × the calibration.
        const skyHorizon = new THREE.Color(0.9, 1.0, 1.1);
        const skyZenith = new THREE.Color(0.25, 0.45, 0.85);
        phone.atmosphere.sampleSky({ bands: { horizon: skyHorizon, zenith: skyZenith } });
        for (const c of ['r', 'g', 'b']) {
            const expected = albedo[c] * (0.25 * skyHorizon[c] + 0.75 * skyZenith[c]) * ENV_INTENSITY.day * PHONE_SKY.terrainFill;
            near(material.emissive[c], expected, `${slug}: the fill's ${c} from the sampled sky`, 1e-9);
        }
        const dry = material.emissive.g;
        phone.atmosphere.setWeather(true, { immediate: true });
        assert.ok(material.emissive.g < dry, `${slug}: the rain lowers the fill (env ${WEATHER_WET.envIntensity})`);
        phone.atmosphere.dispose();

        const desk = makeAtmosphere(slug, { lowPower: false });
        const standard = new THREE.MeshStandardMaterial();
        desk.atmosphere.setTerrainFill(standard, albedo);
        assert.equal(standard.emissive.getHex(), 0, `${slug}: desktop has IBL, no fill`);
        desk.atmosphere.dispose();
    }
    const night = makeAtmosphere('losail');
    const material = new THREE.MeshLambertMaterial({ emissive: 0x112233 });
    night.atmosphere.setTerrainFill(material, albedo);
    assert.equal(material.emissive.getHex(), 0, 'night: no fill, the floodlit track stays the brightest ground');
    night.atmosphere.setTerrainFill(new THREE.MeshBasicMaterial(), albedo);
    night.atmosphere.dispose();
});

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean', { atMost: 4 });
    const leak = probeAllocations(self, 'leak');
    check(`the phone weather frame with the terrain fill allocates nothing on TurboFan (median ${clean.toFixed(2)} B/call; the leak control sees ${leak.toFixed(0)})`, () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `the phone weather frame allocates ${clean.toFixed(1)} B/call`);
    });
}

/**
 * @param {boolean} leak
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const renderer = { toneMappingExposure: 1 };
    const atmosphere = createAtmosphere({ renderer, scene: new THREE.Scene(), circuit: circuitFor('red_bull_ring'), slug: 'red_bull_ring', visualsV2: true, lowPower: true });
    atmosphere.setTerrainFill(new THREE.MeshLambertMaterial(), new THREE.Color(0.2, 0.3, 0.1));
    const position = new THREE.Vector3(0, 2, 0);
    const kept = new Array(64).fill(null);

    return (i) => {
        position.x = (i % 1000) * 0.5;
        if (i % 360 === 0) {
            atmosphere.setWeather((i / 360) % 2 < 1);
        }
        atmosphere.update(1 / 60, position, false, 'eye');
        if (leak) {
            kept[i & 63] = { i };
        }
    };
}

// ─── Verge bushes (W1.6) ────────────────────────────────────────────────────

check('verge bushes: beyond the barrier line on their own row and clear of every other section; the near forest\'s material and shadow material', () => {
    const matrix = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const lines = [];
    for (const slug of ['monza', 'red_bull_ring', 'losail', 'suzuka', 'zandvoort']) {
        const { circuit, track } = trackFor(slug);
        for (const lowPower of [false, true]) {
            const vegetation = buildVegetation(track, circuit, { heightAt: () => 0 }, { lowPower, birds: false, quality: lowPower ? null : DESKTOP_HIGH });
            const bushes = vegetation.group.children.find((mesh) => mesh.name === 'verge-bushes');
            assert.ok(bushes && bushes.count > 0, `${slug}: bushes`);
            const forest = vegetation.group.children.filter((mesh) => mesh.name.startsWith('forest-') && mesh.name !== 'forest-billboards');
            for (const mesh of forest) {
                assert.equal(mesh.material, bushes.material, `${slug}: one material with the near forest`);
                if (!lowPower) {
                    assert.equal(mesh.customDepthMaterial, bushes.customDepthMaterial, `${slug}: one shadow material`);
                }
            }
            assert.ok(bushes.material.map, 'the canopy atlas');
            assert.equal(bushes.castShadow, !lowPower);
            let minEdge = Infinity;
            for (let n = 0; n < bushes.count; n++) {
                bushes.getMatrixAt(n, matrix);
                p.setFromMatrixPosition(matrix);
                let best = Infinity;
                for (let i = 0; i < track.count; i++) {
                    const d = Math.hypot(p.x - track.xs[i], p.z - track.zs[i]) - track.halfWidths[i];
                    if (d < best) {
                        best = d;
                    }
                }
                minEdge = Math.min(minEdge, best);
            }
            // ≥ 12 m from the asphalt edge of every section (point-sampled centreline: 0.5 m of slack).
            assert.ok(minEdge >= 11.5, `${slug}: nearest bush ${minEdge.toFixed(2)} m from any asphalt edge`);
            if (!lowPower) {
                lines.push(`${slug} ${bushes.count} (≥ ${minEdge.toFixed(1)} m)`);
            }
            vegetation.dispose();
        }
    }
    console.log(`    ${lines.join(', ')}`);
});

check('rescue (R) keeps its programs: no bushes where no near forest compiled the canopy material; bushes where one did', () => {
    for (const [slug, expectBushes] of [['losail', false], ['bahrain', false], ['albert_park', false], ['monza', true]]) {
        const { circuit, track } = trackFor(slug);
        const vegetation = buildVegetation(track, circuit, { heightAt: () => 0 }, { lowPower: false, birds: false, quality: RESCUE });
        const bushes = vegetation.group.children.find((mesh) => mesh.name === 'verge-bushes');
        assert.equal(Boolean(bushes), expectBushes, `${slug} on R`);
        vegetation.dispose();
        const desk = buildVegetation(track, circuit, { heightAt: () => 0 }, { lowPower: false, birds: false, quality: DESKTOP_HIGH });
        assert.ok(desk.group.children.some((mesh) => mesh.name === 'verge-bushes'), `${slug} keeps its bushes off R`);
        desk.dispose();
    }
});

check('night vegetation darkens with the ground (instance colours × the night falloff at its distance from the asphalt); by day untouched', () => {
    for (const slug of ['losail', 'yas_marina']) {
        const { circuit, track } = trackFor(slug);
        const dayCircuit = { ...circuit, atmosphere: { ...circuit.atmosphere, night: false }, look: { ...circuit.look, preset: 'day' } };
        const options = { lowPower: true, birds: false, visualsV2: true, quality: { adaptive: false } };
        const night = buildVegetation(track, circuit, { heightAt: () => 0 }, options);
        const day = buildVegetation(track, dayCircuit, { heightAt: () => 0 }, options);
        const curve = nightGroundCurve(circuit, options);
        for (const name of ['verge-bushes', 'forest-shrub', 'forest-billboards']) {
            const n = night.group.children.find((mesh) => mesh.name === name);
            const d = day.group.children.find((mesh) => mesh.name === name);
            if (!n || !d) {
                continue;
            }
            const cn = new THREE.Color();
            const cd = new THREE.Color();
            let worst = 0;
            for (let i = 0; i < n.count; i++) {
                n.getColorAt(i, cn);
                d.getColorAt(i, cd);
                worst = Math.max(worst, cn.g / Math.max(cd.g, 1e-6));
            }
            // Every instance stands ≥ 12 m beyond an edge (bushes) or further (forest): never above the 12 m value.
            assert.ok(worst <= nightGroundFade(name === 'verge-bushes' ? 11.5 : 0, curve) + 1e-6, `${slug} ${name}: ×${worst.toFixed(3)}`);
        }
        night.dispose();
        day.dispose();
    }
});

// ─── The built verge (mesh.js buildTrackMeshes) ─────────────────────────────

{
    // mesh.js paints canvases (hoardings, crowd, garages): a 2D context that draws nothing, as trackside-selftest.
    const gradient = () => ({ addColorStop() {} });
    const context = new Proxy(
        {
            measureText: (text) => ({ width: String(text).length * 10 }),
            createLinearGradient: gradient,
            createRadialGradient: gradient,
            createPattern: () => ({}),
            getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }),
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
        },
        { get: (target, key) => (key in target ? target[key] : () => {}) }
    );
    globalThis.document ??= { createElement: () => ({ width: 300, height: 150, getContext: () => context }) };
    const { buildTrackMeshes } = await import('../../resources/js/game/mesh.js');
    const vergeOf = (group) => {
        let verge = null;
        group.traverse((object) => {
            if (object.isMesh && object.material === group.userData.surfaces?.grass) {
                verge = object;
            }
        });
        assert.ok(verge, 'the verge mesh (userData.surfaces.grass)');
        return verge;
    };

    check('the built verge (mesh.js) takes the night falloff per vertex, on the full verge and the short street verge, both flag states', () => {
        const lines = [];
        for (const [slug, options] of [
            ['losail', { lowPower: true, visualsV2: false, quality: { adaptive: false } }],
            ['losail', { lowPower: false, visualsV2: true, quality: DESKTOP_HIGH }],
            ['vegas', { lowPower: false, visualsV2: false, quality: DESKTOP_HIGH }],
            ['vegas', { lowPower: true, visualsV2: true, quality: { adaptive: false } }],
        ]) {
            const { circuit, track } = trackFor(slug);
            const curve = nightGroundCurve(circuit, options);
            assert.ok(curve, `${slug}: a night curve`);
            // The same circuit by day is the reference: the verge's geometry does not depend on the night.
            const dayCircuit = { ...circuit, atmosphere: { ...circuit.atmosphere, night: false } };
            const nightGroup = buildTrackMeshes(track, circuit, options);
            const dayGroup = buildTrackMeshes(track, dayCircuit, options);
            const night = vergeOf(nightGroup).geometry;
            const day = vergeOf(dayGroup).geometry;
            const nightColor = night.getAttribute('color');
            const dayColor = day.getAttribute('color');
            const lateral = night.getAttribute('aLateral');
            const half = night.getAttribute('aHalfWidth');
            assert.equal(nightColor.count, dayColor.count, `${slug}: one verge geometry by day and by night`);
            let beyond = 0;
            let maxEdge = 0;
            for (let v = 0; v < nightColor.count; v++) {
                const edge = Math.abs(lateral.getX(v)) - half.getX(v);
                // The floodlight on the first metres (nightFlood.js), gone where the terrain takes over.
                const reach = circuit.streetWalls === true ? NIGHT_GROUND_START.street : NIGHT_GROUND_START.verge - 2;
                const lit = options.visualsV2 ? 1 + ((circuit.streetWalls === true ? NIGHT_FLOOD.street : NIGHT_FLOOD.edge) - 1) * Math.min(1, Math.max(0, 1 - edge / reach)) : 1;
                assert.ok(edge < reach || lit === 1);
                const k = nightGroundFade(edge, curve) * lit;
                near(nightColor.getX(v), dayColor.getX(v) * k, `${slug} vertex ${v} (${edge.toFixed(2)} m) r`, 1e-5);
                near(nightColor.getZ(v), dayColor.getZ(v) * k, `${slug} vertex ${v} (${edge.toFixed(2)} m) b`, 1e-5);
                if (edge > 3) {
                    beyond++;
                }
                maxEdge = Math.max(maxEdge, edge);
            }
            assert.ok(beyond > 0, `${slug}: the verge reaches beyond 3 m`);
            lines.push(`${slug}/${options.lowPower ? 'phone' : 'desk'}/v2 ${options.visualsV2 ? 'on' : 'off'} to ${maxEdge.toFixed(1)} m`);
            nightGroup.userData.dispose?.();
            dayGroup.userData.dispose?.();
        }
        console.log(`    ${lines.join('; ')}`);
    });

    // ─── The floodlit road (step 7 W7, NIGHT 2; nightFlood.js) ──────────────

    check('the floodlight lifts road, kerbs, walls and the fences\' wire and nothing else: no house or tree gets a brighter colour; off, by day and on rescue nothing does', () => {
        for (const slug of ['bahrain', 'jeddah', 'vegas']) {
            for (const lowPower of [false, true]) {
                const { circuit, track } = trackFor(slug);
                const quality = lowPower ? { adaptive: false } : DESKTOP_HIGH;
                const lifted = (group) => {
                    const found = new Map();
                    group.traverse((object) => {
                        for (const material of [object.material].flat()) {
                            if (material?.isMeshStandardMaterial && Math.max(...material.color.toArray()) > 1.0001) {
                                found.set(material, object);
                            }
                        }
                    });
                    return found;
                };
                const group = buildTrackMeshes(track, circuit, { lowPower, visualsV2: true, quality });
                const { surfaces } = group.userData;
                near(surfaces.kerb.color.g, NIGHT_FLOOD.kerb, `${slug}: the kerb`, 1e-9);
                const found = lifted(group);
                assert.ok(found.has(surfaces.kerb) && found.size >= 3, `${slug}: kerbs, walls and the pit lane (${found.size})`);
                for (const material of found.keys()) {
                    const [r, g, b] = material.color.toArray();
                    const wall = r === g && g === b && (g === NIGHT_FLOOD.wall || g === NIGHT_FLOOD.kerb);
                    const lane = [r, g, b].every((value, k) => Math.abs(value - NIGHT_FLOOD.road[k]) < 1e-9);
                    if (r === NIGHT_FLOOD.fence && g === r && b === r) {
                        assert.ok(material.alphaTest > 0 && material.map, `${slug}: the fence`);
                        continue;
                    }
                    assert.ok(wall || lane, `${slug}: ${material.name || material.type} ${material.color.toArray()}`);
                    assert.ok(!material.transparent && !(material.alphaTest > 0) && !(material.emissiveIntensity > 0 && material.emissiveMap), `${slug}: neither wire nor windows`);
                }
                group.userData.dispose?.();
                const plain = [{ lowPower, visualsV2: false, quality }];
                if (!lowPower) {
                    plain.push({ lowPower, visualsV2: true, quality: RESCUE });
                }
                for (const options of plain) {
                    const other = buildTrackMeshes(track, circuit, options);
                    assert.equal(lifted(other).size, 0, `${slug}: today's colours ${JSON.stringify(options)}`);
                    other.userData.dispose?.();
                }
            }
        }
    });
}

check('the floodlight belongs to the night circuits; the cockpit, whose meter holds little road, moves its exposure key least', () => {
    for (const [slug, circuit] of Object.entries(CIRCUITS)) {
        const { road, kerb, wall, fence, post, edge, street, car, pool, keyEV } = nightFlood(circuit, true);
        const lit = [...road, kerb, wall, fence, post, edge, street, car].every((gain) => gain > 1) && pool < 1 && Object.values(keyEV).every((ev) => ev > 0);
        const plain = [...road, kerb, wall, fence, post, edge, street, car, pool].every((gain) => gain === 1) && Object.values(keyEV).every((ev) => ev === 0);
        assert.ok(circuit.atmosphere?.night === true ? lit : plain, `${slug}: ${lit ? 'lit' : 'not lit'}`);
        assert.deepEqual(Object.keys(keyEV).sort(), ['chase', 'onboard', 'tv'], 'a key for every camera of atmosphere.js');
    }
    assert.ok(NIGHT_FLOOD.keyEV.onboard < 0.5 * NIGHT_FLOOD.keyEV.chase, 'the cockpit');
});

for (const [slug, lowPower] of [['bahrain', false], ['bahrain', true], ['yas_marina', false], ['yas_marina', true], ['silverstone', false]]) {
    // The paint is mixed in by the shader as an absolute colour: no material colour reaches it.
    const { circuit, track } = trackFor(slug);
    const look = surfaceLookFor(slug).runoffPaint;
    const { road } = nightFlood(circuit, true);
    const painted = async (options) => {
        const controller = applySurfaceShaders({ runoff: new THREE.MeshStandardMaterial() }, track, circuit, { tier: lowPower ? 'P' : 'H', lowPower, visualsV2: true, phase3: true, ...options });
        await controller.ready;
        const { uRoColor, uRoStripe } = controller.uniforms;
        const colours = [uRoColor.value.toArray(), uRoStripe.value.toArray()];
        controller.dispose();
        return colours;
    };
    const [lit, plain] = [await painted({ paintGain: road }), await painted({})];
    check(`${slug} ${lowPower ? 'phone' : 'desktop'}: the painted run-off is lit with the asphalt round it`, () => {
        for (const [index, authored] of [look.color, look.stripes ?? [0, 0, 0]].entries()) {
            for (let c = 0; c < 3; c++) {
                near(plain[index][c], authored[c], `${slug}: as authored without the gain`, 1e-9);
                near(lit[index][c], authored[c] * road[c], `${slug}: × the road's gain`, 1e-9);
            }
        }
        if (circuit.atmosphere?.night === true) {
            // The asphalt maps' mean is 0.098, the run-off's tone 1.08.
            const share = lit[0][1] / (0.098 * 1.08 * road[1]);
            assert.ok(share > 0.9 && share < 1.2, `the paint at ${share.toFixed(2)} of the run-off round it`);
        }
    });
}

check('photosensitivity of the floodlit road: the pools add less than before and are flatter against the floor, nothing striped gets brighter than it was under a lamp, no dark patch or shadow makes a step of 0.1', () => {
    const { road, kerb, wall, car, pool } = NIGHT_FLOOD;
    // three's Neutral curve on grey under its shoulder: scene × exposure → relative luminance.
    const drawn = (x) => (x < 0.08 ? 6.25 * x * x : x - 0.04);
    // Read off the lab's frames of 22.12 (w67/night2/work/today.json): the road between the pools and in the
    // brightest one, scene × the night exposure, on the six circuits.
    const FLOORS = [0.045, 0.063];
    const LAMP = 0.085;
    for (const floor of FLOORS) {
        const before = drawn(floor + LAMP) - drawn(floor);
        const lit = road[1] * floor;
        const after = drawn(lit + road[1] * pool * LAMP) - drawn(lit);
        assert.ok(after < 0.85 * before, `the pool on the road: ${after.toFixed(3)} against ${before.toFixed(3)}`);
        assert.ok((drawn(lit) + after) / drawn(lit) < 0.45 * ((drawn(floor) + before) / drawn(floor)), 'flatter against the floor');
        // A rubbered line (0.68), a shadow of the key (0.57), a repaired patch (0.82).
        for (const share of [0.57, 0.68, 0.82]) {
            assert.ok(drawn(lit) - drawn(lit * share) < 0.1, `×${share} on the lit road: ${(drawn(lit) - drawn(lit * share)).toFixed(3)}`);
        }
    }
    for (const [name, gain] of Object.entries({ kerb, wall, car })) {
        assert.ok(gain > 1 && gain * (1 + pool) <= 2, `${name}: ${gain} under a lamp as bright as the floor`);
    }
    assert.ok(road[1] * pool < 0.75, 'the pool on the asphalt, linear');
    assert.ok(road[0] > road[1] && road[1] > road[2], 'the road\'s light is whiter than the key\'s blue');
});

{
    const { COLORS, buildTrackMeshes } = await import('../../resources/js/game/mesh.js');

    // ─── Wiring (fails until the patches are applied) ───────────────────────

    check('mesh.js lifts the pre-wave road at night (step7/w1/patches/ENV-C-mesh.js.md patch 2); the v2 road and day roads keep their colour', () => {
        const flat = new THREE.Color(COLORS.asphalt);
        for (const [slug, options, gain] of [
            ['vegas', { lowPower: false, visualsV2: false, quality: DESKTOP_HIGH }, NIGHT_ROAD_GAIN],
            ['losail', { lowPower: true, visualsV2: false, quality: { adaptive: false } }, NIGHT_ROAD_GAIN],
            ['yas_marina', { lowPower: false, visualsV2: true, quality: RESCUE }, NIGHT_ROAD_GAIN],
            ['vegas', { lowPower: false, visualsV2: true, quality: DESKTOP_HIGH }, 1],
            ['losail', { lowPower: true, visualsV2: true, quality: { adaptive: false } }, 1],
            ['monza', { lowPower: false, visualsV2: false, quality: DESKTOP_HIGH }, 1],
        ]) {
            const { circuit, track } = trackFor(slug);
            const group = buildTrackMeshes(track, circuit, options);
            const asphalt = group.userData.surfaces?.asphalt;
            assert.ok(asphalt?.color?.isColor, `${slug}: the asphalt material (userData.surfaces.asphalt)`);
            const label = `${slug} (v2 ${options.visualsV2}, ${options.lowPower ? 'phone' : options.quality === RESCUE ? 'rescue' : 'desktop'})`;
            near(asphalt.color.r, flat.r * gain, `${label}: asphalt r ×${gain}`, 1e-6);
            near(asphalt.color.b, flat.b * gain, `${label}: asphalt b ×${gain}`, 1e-6);
            group.userData.dispose?.();
        }
    });
}

// ─── Game.js wiring ─────────────────────────────────────────────────────────

check('Game.js reads the data (step7/w1/patches/ENV-C-Game.js.md): the star count per circuit; the phone terrain gets its fill', () => {
    // The star flags and the fill do nothing until Game reads them: pin the two call sites (whitespace-tolerant).
    const game = readFileSync('resources/js/game/Game.js', 'utf8');
    assert.ok(/const starCount = night \? Math\.round\(450 \* \(atmosphere\.stars \?\? 1\)\) : 0;\s*if \(starCount > 0\) \{/.test(game), 'edit 2: the star count reads atmosphere.stars');
    assert.ok(!/const starCount = 450;/.test(game), 'edit 2: the fixed 450 stars are gone');
    assert.ok(/\bmapped: new THREE\.Color\(\.\.\.flood\)\.multiply\(road\)/.test(game) && /frame\.flood = nightFlood\(this\.circuit, this\.visualsV2 && !this\.rescueBuilt\)\.car;/.test(game), 'the floodlight on the mapped road and on the cars');
    assert.ok(/runoffMapped: new THREE\.Color\(\.\.\.flood\)\.multiplyScalar\(1\.08\)/.test(game) && /paintGain: nightFlood\(this\.circuit, this\.visualsV2 && !this\.rescueBuilt\)\.road,/.test(game), 'on the asphalt run-off and its paint');
    const flats = game.match(/const \[flat, flatRunoff\] = flood\[0\] > 1 \? \[([\d.]+), ([\d.]+)\] : \[1, 1\];/);
    const [flatRoad, flatRunoff] = [new THREE.Color(0x35353b).g * Number(flats?.[1]), new THREE.Color(0x46464c).g * Number(flats?.[2])];
    assert.ok(Math.abs(flatRunoff / flatRoad - 1.08) < 0.06, `a drop to rescue keeps the run-off beside the road, ×${(flatRunoff / flatRoad).toFixed(2)}`);
    const atmosphere = readFileSync('resources/js/game/atmosphere.js', 'utf8');
    assert.ok(/const floodEV = nightFlood\(circuit, farDepth\)\.keyEV;/.test(atmosphere) && /exposureKeyFor\(keySlug, profile, presetName\) \+ floodEV\[profile\]/.test(atmosphere), 'the exposure key moves with the road, per camera');
    assert.ok(/this\.atmosphere\?\.setTerrainFill\(\s*this\.trackGroup\.userData\.terrain\?\.mesh\.material,\s*this\.trackGroup\.userData\.sampler\?\.meanColor\s*\)/.test(game), 'edit 1: the phone terrain fill');
});

console.log(`\nNight ground, phone sky and verge bushes: ${checks} checks passed.`);
