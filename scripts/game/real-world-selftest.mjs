/**
 * One question for the whole real world: wood, clouds, people, cities, grandstands and pits come to the same players
 * (High, Ultra, Auto at a learnt stage 0), and nobody asks a question of his own. No browser, no build.
 *
 *   node scripts/game/real-world-selftest.mjs
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

import { CIRCUITS, circuitFor, lessNatureFor, realCityFor, realNatureFor, realStandsFor, realWorldFor } from '../../resources/js/game/circuits.js';
import { resolveRenderTier } from '../../resources/js/game/renderTier.js';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const PAGE = read('resources/js/Pages/Game/Index.vue');
const GAME = read('resources/js/game/Game.js');
const literal = (name) => Function(`return (${PAGE.match(new RegExp(`const ${name} = (\\{[\\s\\S]*?\\n?\\});\\n`))[1]})`)();
const PRESETS = { auto: null, ...literal('QUALITY_PRESETS'), rescue: literal('SAFE_GRAPHICS') };
/** The cities that wait for their pictures and their flash reading. */
const WAITING = ['bahrain', 'imola', 'losail', 'monza', 'spa', 'yas_marina'];
const CITIES = ['albert_park', 'baku', 'catalunya', 'hungaroring', 'interlagos', 'jeddah', 'marina_bay', 'miami', 'monaco', 'rodriguez', 'shanghai', 'silverstone', 'suzuka', 'vegas'];

let checks = 0;
function check(name, test) {
    const said = test();
    checks++;
    console.log(`✓ ${name}${said ? `: ${said}` : ''}`);
}

check('every preset, device and memory: all of it or none of it', () => {
    const chosen = new Set();
    const lighter = new Set();
    let cases = 0;
    for (const [preset, quality] of Object.entries(PRESETS)) {
        for (const lowPower of [true, false]) {
            for (const visualsV2 of [true, false]) {
                for (const qualityMemory of [undefined, { stage: 0, known: false }, { stage: 0, known: true }, { stage: 1, known: true }, { stage: 2, known: true }]) {
                    // Game's own defaults under the page's patch; the ceilings only take away and stand in nature-prefetch-selftest.
                    const own = { adaptive: true, postFx: !lowPower, shadows: lowPower ? 'low' : 'high', csmQuality: lowPower ? 'low' : 'auto', ...quality };
                    const session = { lowPower, visualsV2, quality: own, qualityMemory };
                    const world = realWorldFor(session);
                    const slow = own.adaptive === true && qualityMemory?.known === true && qualityMemory.stage > 0;
                    const less = !world && !lowPower && visualsV2 && own.postFx !== false && own.shadows !== 'off' && !slow;
                    const said = JSON.stringify({ preset, lowPower, visualsV2, qualityMemory });
                    cases++;
                    for (const [slug, circuit] of Object.entries(CIRCUITS)) {
                        assert.equal(realNatureFor(circuit, session), world ? circuit.nature : null, `${slug} nature ${said}`);
                        assert.equal(lessNatureFor(circuit, session), less ? circuit.nature : null, `${slug} the lighter nature ${said}`);
                        assert.equal(realCityFor(circuit, session) !== null, world && CITIES.includes(slug), `${slug} city ${said}`);
                    }
                    assert.equal(realStandsFor(session), world, `stands ${said}`);
                    if (less) {
                        lighter.add(own.adaptive === true ? `auto ${qualityMemory?.known === true ? qualityMemory.stage : 'new'}` : preset);
                    }
                    if (world) {
                        const { tier } = resolveRenderTier({ lowPower, quality: own, autoStage: own.adaptive === true ? qualityMemory?.stage ?? 0 : 0 });
                        assert.match(tier, /^[HU]$/, `the clouds want High or Ultra ${said}`);
                        chosen.add(own.adaptive === true ? `auto ${qualityMemory.stage}` : preset);
                    }
                }
            }
        }
    }
    assert.deepEqual([...chosen].sort(), ['auto 0', 'high', 'ultra']);
    assert.deepEqual([...lighter].sort(), ['auto new', 'medium']);

    return `${cases} sessions, 24 circuits`;
});

check('every circuit has plants; the cities that wait are named and off', () => {
    assert.equal(Object.values(CIRCUITS).filter((circuit) => circuit.nature).length, 24);
    assert.deepEqual(Object.keys(CIRCUITS).filter((slug) => circuitFor(slug).realCity && !circuitFor(slug).realCity.off).sort(), CITIES);
    assert.deepEqual(Object.keys(CIRCUITS).filter((slug) => circuitFor(slug).realCity?.off).sort(), WAITING);
});

check('clouds and people come with the plants\' line, stands and pits with one answer, and no module asks alone', () => {
    for (const [slug, circuit] of Object.entries(CIRCUITS)) {
        assert.equal(circuit.look?.clouds?.volume ?? null, null, `${slug}: clouds without the wood`);
    }
    assert.equal(GAME.match(/realStandsFor\(this\)/g).length, 1);
    assert.match(GAME, /this\.standsReady = builtStands\s*\?/);
    assert.match(GAME, /this\.pitsReady = realStands \|\| \(builtStands && !PLAIN_PITS\.includes\(trackData\.slug\)\)\s*\?/);
    assert.equal(GAME.match(/\(realStands \? 'full' : 'small'\)/g).length, 2, 'the light form for everybody else');
    assert.match(GAME, /bare: this\.lowPower \|\| this\.renderTier\.composer \? 0 : this\.renderer\.toneMappingExposure,/, 'the crowd without a blur: Low alone');
    assert.match(GAME, /this\.realCity = realCityFor\(this\.circuit, this\);/);
    assert.match(GAME, /this\.natureLine = realNatureFor\(this\.circuit, this\) \|\| lessNatureFor\(this\.circuit, this\)\s*\?/);
    // Asked after the memory of the device is there.
    assert.ok(GAME.indexOf('this.qualityMemory = createQualityMemory(') < GAME.indexOf('realCityFor(this.circuit, this)'));
    // natureSession.js reads Ultra for the reach of its shadows, once it is there.
    for (const file of ['realNature.js', 'realPeople.js', 'realCity.js', 'cityHalls.js', 'cityMaterial.js', 'cityGround.js', 'realStands.js', 'realPits.js']) {
        assert.doesNotMatch(read(`resources/js/game/${file}`), /csmQuality|adaptive|qualityMemory/, `${file} asks for the preset itself`);
    }
});

check('the licence stands beside every picture with people from Rocketbox', () => {
    for (const folder of ['city', 'pits', 'real/people']) {
        const text = read(`public/game-textures/${folder}/LICENSE.txt`);
        assert.match(text, /MIT License\s+Copyright \(c\) 2020 Microsoft/, folder);
        assert.match(text, /The above copyright notice and this permission notice shall be included/, folder);
        assert.ok(readdirSync(new URL(`../../public/game-textures/${folder}`, import.meta.url)).some((name) => name.endsWith('.webp')), folder);
    }
    assert.ok(existsSync(new URL('../../public/game-textures/city/crowd.webp', import.meta.url)));
});

console.log(`real-world-selftest: ${checks} checks passed`);
