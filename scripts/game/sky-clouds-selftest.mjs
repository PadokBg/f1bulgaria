/**
 * The volume clouds (skyClouds.js, cloudField.js, cloudNoise.js, cloudMoods.js)
 * on the CPU, no browser: the noise is the same on every machine, the moods are
 * whole and named only where they are meant, the tiers that must not change ask
 * for nothing, the shade on the land is soft enough for racing speed, and the
 * two copies of the density (shader and CPU) are changed together.
 *
 *   node scripts/game/sky-clouds-selftest.mjs [--print-pins]
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CIRCUITS } from '../../resources/js/game/circuits.js';
import { natureLine } from '../../resources/js/game/natureSession.js';
import { createCloudField } from '../../resources/js/game/cloudField.js';
import { CLOUD_MOODS } from '../../resources/js/game/cloudMoods.js';
import { cloudNoiseTasks } from '../../resources/js/game/cloudNoise.js';
import { GRADE_SHADER } from '../../resources/js/game/postfx.js';
import { syncClouds } from '../../resources/js/game/roomDesktop.js';
import { cloudShadeMap, keepSkyStill, paler } from '../../resources/js/game/skyClouds.js';

const GAME = join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'resources', 'js', 'game');
const print = process.argv.includes('--print-pins');
const sha = (data) => createHash('sha1').update(data).digest('hex').slice(0, 12);
const PINS = {
    shape: '38b806caa609',
    detail: '1f2d824f3bfe',
    weather: '76229a9705b6',
    shader: '6681b878f399',
    cpu: '14e92d19aa49',
};
let checks = 0;
async function check(name, test) {
    await test();
    checks++;
    console.log(`✓ ${name}`);
}

const tasks = cloudNoiseTasks();
let step = tasks.next();
while (!step.done) {
    step = tasks.next();
}
const noise = step.value;
const between = (text, from, to) => {
    const start = text.indexOf(from);
    assert.ok(start >= 0, `${from} is gone`);

    return text.slice(start, text.indexOf(to, start)).replace(/\s+/g, ' ');
};
const found = {
    shape: sha(noise.shape.data),
    detail: sha(noise.detail.data),
    weather: sha(noise.weather.data),
    shader: sha(between(readFileSync(join(GAME, 'skyClouds.js'), 'utf8'), 'float cloudDensity(', 'float lobe(')),
    cpu: sha(between(readFileSync(join(GAME, 'cloudField.js'), 'utf8'), 'function densityAt(', '/**')),
};
if (print) {
    console.log(found);
    process.exit(0);
}

await check('the noise is the same in every run and on every machine', () => {
    for (const name of ['shape', 'detail', 'weather']) {
        assert.equal(found[name], PINS[name], name);
    }
    assert.ok(noise.shape.size <= 64 && noise.detail.size <= 64);
});

await check('the density in the shader and on the CPU were last changed together', () => {
    assert.equal(found.shader, PINS.shader, 'the shader changed: change cloudField.js densityAt too, then both pins');
    assert.equal(found.cpu, PINS.cpu, 'cloudField.js changed: change the shader too, then both pins');
});

await check('every mood is whole, and circuits name moods that exist', async () => {
    const keys = Object.keys(CLOUD_MOODS.ceiling).sort();
    for (const [name, mood] of Object.entries(CLOUD_MOODS)) {
        assert.deepEqual(Object.keys(mood).sort(), keys, name);
        for (const value of Object.values(mood).flat()) {
            assert.ok(Number.isFinite(value), name);
        }
        const field = createCloudField(noise, mood);
        let most = 0;
        for (let i = 0; i < 4000; i++) {
            most = Math.max(most, field.densityAt((i * 977) % 15000, mood.base + ((i * 37) % 100) * 0.01 * mood.thick, (i * 1321) % 15000, true));
        }
        assert.ok(most > mood.density * 0.2 && most <= mood.density, `${name}: ${most}`);
        assert.equal(field.densityAt(0, mood.base - 1, 0, true), 0);
        const through = field.throughLayer(0, 0, { x: 0.5, y: 0.6, z: 0.62 });
        assert.ok(through >= 0 && through <= 1);
    }
    // Who has them: the circuits' lines of the real nature (nature/*.js), by day, each with numbers that a mood knows.
    let named = 0;
    for (const [slug, circuit] of Object.entries(CIRCUITS)) {
        assert.equal(circuit.look.clouds.volume, undefined, slug);
        const { sky, night } = natureLine((await import(`../../resources/js/game/nature/${circuit.nature}.js`)).default[slug]);
        assert.equal(Boolean(sky), circuit.atmosphere.night !== true, slug);
        assert.equal(Boolean(night), circuit.atmosphere.night === true, slug);
        if (sky) {
            const { mood, ...own } = sky;
            assert.ok(CLOUD_MOODS[mood], slug);
            Object.entries(own).forEach(([name, value]) => assert.equal([].concat(value).length, [].concat(CLOUD_MOODS[mood][name] ?? null).length, `${slug}: ${name}`));
            named++;
        }
    }
    assert.equal(named, 18);
});

/** Spa with the word its nature gives it. */
const cloudy = { ...CIRCUITS.spa, look: { ...CIRCUITS.spa.look, clouds: { ...CIRCUITS.spa.look.clouds, volume: { mood: 'ceiling' } } } };

await check('Medium, Low, phone, rescue, visuals v2 off, the rain and the other circuits ask for nothing', async () => {
    const game = (tier, more = {}) => ({ renderTier: { tier }, visualsV2: true, disposed: false, circuit: cloudy, quality: {}, ...more });
    const quiet = [game('M'), game('L'), game('P'), game('R'), game('H', { visualsV2: false }), game('U', { circuit: CIRCUITS.monaco }), game('H', { weather: 'wet' })];
    for (const one of quiet) {
        await syncClouds(one);
        assert.equal(one.skyCloudsWanted, false);
        assert.ok(!one.skyCloudsLoad && !one.skyClouds);
    }
});

await check('clouds that a change of tier takes away fade, and stop at once without the composer', () => {
    const calls = [];
    const skyClouds = { show: (...args) => calls.push(args) };
    const base = { visualsV2: true, disposed: false, circuit: cloudy, skyClouds };
    syncClouds({ ...base, renderTier: { tier: 'M' }, quality: { postFx: true } });
    syncClouds({ ...base, renderTier: { tier: 'L' }, quality: { postFx: false } });
    syncClouds({ ...base, renderTier: { tier: 'U' }, quality: { postFx: true } });
    assert.deepEqual(calls, [[false, false], [false, true], [true, false]]);
});

await check('on television the clouds pale to the line\'s share in half a second, and the player\'s cameras get them back', () => {
    const run = (from, target, seconds, dt = 1 / 60) => {
        let pale = from;
        for (let t = 0; t < seconds - 1e-9; t += dt) {
            pale = paler(pale, target, dt);
        }

        return pale;
    };
    assert.equal(run(0, 0.5, 0.6), 0.5);
    assert.ok(Math.abs(run(0, 0.5, 0.25) - 0.25) < 0.02, 'half way after a quarter of a second');
    assert.equal(run(0.5, 0, 0.6), 0);
    assert.equal(run(0.5, 0.5, 1), 0.5, 'a cut from one television camera to the next changes nothing');
    assert.equal(paler(0.2, 0.5, 0), 0.2, 'a held replay holds it');
    const text = readFileSync(join(GAME, 'skyClouds.js'), 'utf8');
    assert.match(text, /cloud = mix\( cloud, bare \* c\.b, uPale \);/);
    assert.match(readFileSync(join(GAME, 'roomDesktop.js'), 'utf8'), /const tv = game\.replay !== null && game\.tvDirector\?\.active === true && game\.replayView === 'tv';\n\s*game\.skyClouds\?\.update\(dt, tv\);/);
});

await check('the shade on the land changes over seconds at 90 m/s', () => {
    for (const [name, mood] of Object.entries(CLOUD_MOODS)) {
        const { size, data } = cloudShadeMap(noise.weather, mood);
        const light = (x, y) => {
            const t = Math.min(1, Math.max(0, (data[(((y + size) % size) * size + ((x + size) % size)) * 4 + 3] / 255 - 0.35) / 0.4));

            return t * t * (3 - 2 * t);
        };
        const cells = Math.round((90 * mood.tile[3] ** -1) * size) || 1; // one second of road
        let steepest = 0;
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const seconds = (cells * mood.tile[3]) / size / 90;
                steepest = Math.max(steepest, Math.abs(light(x + cells, y) - light(x, y)) / seconds, Math.abs(light(x, y + cells) - light(x, y)) / seconds);
            }
        }
        // Whole shade is 55 % × the circuit's strength of the direct light.
        assert.ok(steepest < 0.45, `${name}: ${steepest.toFixed(2)} of the shade a second`);
    }
});

await check('the sky keeps still in the chase picture, with and without the build\'s shorter GLSL, and only where asked', () => {
    const source = GRADE_SHADER.fragmentShader;
    for (const text of [source, source.replace(/\n[ \t]+/g, '\n')]) {
        const material = { fragmentShader: text };
        assert.equal(keepSkyStill({ chaseMaterial: material }), true);
        assert.ok(material.needsUpdate && material.fragmentShader !== text);
        material.needsUpdate = false;
        assert.equal(keepSkyStill({ chaseMaterial: material }), true, 'twice is once');
        assert.equal(material.needsUpdate, false);
    }
    assert.equal(GRADE_SHADER.fragmentShader, source);
    assert.equal(keepSkyStill(null), false);
});

console.log(`${checks} checks passed`);
