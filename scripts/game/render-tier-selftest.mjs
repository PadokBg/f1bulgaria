/**
 * The render tier contract (renderTier.js, ultra-plan §2 M12) and the U0
 * contract modules' purity.
 *
 *   node scripts/game/render-tier-selftest.mjs
 *
 * The rules renderTier mirrors are read from their owners' source text and
 * evaluated here, so a change to any of them fails this test instead of
 * silently splitting the tiers: Game.js (clampLowPowerQuality,
 * clampAdaptiveQuality, #applyCockpitShading, the composer and GTAO gates in
 * #setupComposer, the defocus gate, the governor's Auto step), csm.js
 * (profile names and normalizeQualityName) and Game/Index.vue (the presets).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RENDER_TIERS, isPhoneTier, resolveRenderTier, sameRenderTier } from '../../resources/js/game/renderTier.js';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const GAME = read('resources/js/game/Game.js');
const CSM = read('resources/js/game/csm.js');
const INDEX = read('resources/js/Pages/Game/Index.vue');

// ── Source extraction ────────────────────────────────────────────────────

/**
 * Index of the brace closing the one at `open`, skipping comments and
 * string/template literals (no ${} nesting in the code read here).
 */
function matchingBrace(source, open) {
    let depth = 0;
    for (let i = open; i < source.length; i++) {
        const c = source[i];
        if (c === '/' && source[i + 1] === '/') {
            i = source.indexOf('\n', i);
            continue;
        }
        if (c === '/' && source[i + 1] === '*') {
            i = source.indexOf('*/', i) + 1;
            continue;
        }
        if (c === '\'' || c === '"' || c === '`') {
            for (i++; i < source.length && source[i] !== c; i++) {
                if (source[i] === '\\') {
                    i++;
                }
            }
            continue;
        }
        if (c === '{') {
            depth++;
        } else if (c === '}' && --depth === 0) {
            return i;
        }
    }
    throw new Error('unbalanced braces');
}

/** Source of the function/method that starts with `header` (up to its opening brace). */
function block(source, header, file) {
    const start = source.indexOf(header);
    assert.ok(start >= 0, `${file}: "${header}" not found. renderTier.js mirrors it; update both.`);
    const open = source.indexOf('{', start + header.length - 1);
    return source.slice(start, matchingBrace(source, open) + 1);
}

/** Evaluates a Game.js condition with `this` bound to a fake game. */
function thisCondition(expression) {
    const evaluate = new Function(`return (${expression});`);
    return (game) => evaluate.call(game);
}

const clampSource = block(GAME, 'function clamp(v, min, max)', 'Game.js');
const clampLowPowerQuality = new Function(`${clampSource}\n${block(GAME, 'function clampLowPowerQuality(quality)', 'Game.js')}\nreturn clampLowPowerQuality;`)();
const clampAdaptiveQuality = new Function(`${block(GAME, 'function clampAdaptiveQuality(quality, stage)', 'Game.js')}\nreturn clampAdaptiveQuality;`)();

const cockpitShading = block(GAME, '#applyCockpitShading() {', 'Game.js');
const cockpitMatch = /const low = ([^;]+);/.exec(cockpitShading);
assert.ok(cockpitMatch, 'Game.js #applyCockpitShading: `const low = …;` not found. renderTier.cockpitLow mirrors it.');
const gameCockpitLow = thisCondition(cockpitMatch[1]);

const setupComposer = block(GAME, '#setupComposer() {', 'Game.js');
const composerMatch = /if \(([^)]*postFx[^)]*)\)/.exec(setupComposer);
const gtaoMatch = /if \(([^)]*quality\.ao[^)]*)\)/.exec(setupComposer);
assert.ok(composerMatch, 'Game.js #setupComposer: the postFx gate was not found. renderTier.composer mirrors it.');
assert.ok(gtaoMatch, 'Game.js #setupComposer: the GTAO (quality.ao) gate was not found. Tier U mirrors it.');
const gameSkipsComposer = thisCondition(composerMatch[1]);
const gameBuildsGtao = thisCondition(gtaoMatch[1]);

const defocusMatch = /view\.defocusPx = (this\.[^?]+)\?/.exec(GAME);
assert.ok(defocusMatch, 'Game.js: the onboard defocus gate (view.defocusPx = …) was not found. Tier H mirrors it.');
const gameDefocusGate = thisCondition(defocusMatch[1]);

const govern = block(GAME, '#governResolution(rawDt) {', 'Game.js');
// Step 7, W1.9: an Auto step sends no patch of its own. setQuality() re-applies
// clampAdaptiveQuality at the new stage, so the governor's path is the clamp's.
assert.match(govern, /if \(change\.stageChanged\) \{\s*(?:\/\/[^\n]*\s*)*this\.setQuality\(\);\s*\}/,
    'Game.js #governResolution: an Auto step must be setQuality() alone (clampAdaptiveQuality is the patch renderTier mirrors).');
const governorPatch = [null, {}, {}];

// csm.js: the profile names, which one is disabled, and its name resolution.
const profilesBlock = block(CSM, 'const QUALITY_PROFILES = Object.freeze({', 'csm.js');
const csmProfileNames = [...profilesBlock.matchAll(/^\s{4}(\w+): Object\.freeze\(\{/gm)].map((m) => m[1]);
const csmDisabled = [...profilesBlock.matchAll(/^\s{4}(\w+): Object\.freeze\(\{ enabled: false/gm)].map((m) => m[1]);
const normalizeQualityName = new Function('QUALITY_PROFILES', `${block(CSM, 'function normalizeQualityName(quality)', 'csm.js')}\nreturn normalizeQualityName;`)(
    Object.fromEntries(csmProfileNames.map((name) => [name, {}])),
);

// Index.vue presets: `name: { key: value, … },` lines, JSON after quoting.
function objectLiteral(text) {
    const json = text
        .replace(/(\w+):/g, '"$1":')
        .replace(/'/g, '"');
    return JSON.parse(json);
}
const presetsBlock = block(INDEX, 'const QUALITY_PRESETS = {', 'Index.vue');
const PRESETS = Object.fromEntries([...presetsBlock.matchAll(/^\s{4}(\w+): (\{[^}]*\}),/gm)].map((m) => [m[1], objectLiteral(m[2])]));
const safeMatch = /const SAFE_GRAPHICS = (\{[^}]*\});/.exec(INDEX);
assert.ok(safeMatch, 'Index.vue: SAFE_GRAPHICS not found.');
const SAFE_GRAPHICS = objectLiteral(safeMatch[1]);
const automaticBlock = block(INDEX, 'const automatic = {', 'Index.vue');
for (const line of [
    /adaptive: true/,
    /postFx: !instance\.lowPower/,
    /shadows: instance\.lowPower \? 'low' : 'high'/,
    /csmQuality: instance\.lowPower \? 'low' : 'auto'/,
    /ao: false/,
]) {
    assert.match(automaticBlock, line, `Index.vue automatic quality changed (${line}); update the Auto rows below.`);
}
const automatic = (lowPower) => ({
    adaptive: true,
    postFx: !lowPower,
    shadows: lowPower ? 'low' : 'high',
    csmQuality: lowPower ? 'low' : 'auto',
    ao: false,
    particles: lowPower ? 0.5 : 1,
    dpr: 1.5,
});

/** Game constructor defaults (Game.js `this.quality = {…}`), before options.quality. */
const constructorQuality = (lowPower) => ({
    adaptive: true,
    postFx: !lowPower,
    motionBlur: !lowPower,
    shadows: lowPower ? 'low' : 'high',
    csmQuality: lowPower ? 'low' : 'auto',
    ao: false,
    particles: lowPower ? 0.5 : 1,
    dpr: 1,
});

/**
 * setQuality's order: patch, stage reset unless adaptive, adaptive clamp,
 * low-power clamp. `viaGovernor` applies the governor's own stage patch
 * first, as #governResolution does.
 */
function pipeline(patch, { lowPower = false, stage = 0, viaGovernor = false } = {}) {
    const quality = { ...constructorQuality(lowPower), ...patch };
    const autoStage = quality.adaptive === true ? stage : 0;
    if (viaGovernor && autoStage > 0) {
        Object.assign(quality, governorPatch[autoStage]);
    }
    clampAdaptiveQuality(quality, autoStage);
    if (lowPower) {
        clampLowPowerQuality(quality);
    }
    return { quality, autoStage, tier: resolveRenderTier({ lowPower, quality, autoStage }) };
}

// ── The table ────────────────────────────────────────────────────────────

check('Index.vue exposes exactly the presets this table covers', () => {
    assert.deepEqual(Object.keys(PRESETS).sort(), ['high', 'low', 'medium', 'ultra']);
    assert.equal(SAFE_GRAPHICS.shadows, 'off');
});

const EXPECTED = [
    ['Low preset', PRESETS.low, false, 0, { tier: 'L', composer: false, cockpitLow: true, csm: null, surface: 'B', probe: 0, detail: 'basic' }],
    ['Medium preset', PRESETS.medium, false, 0, { tier: 'M', composer: true, cockpitLow: false, csm: 'medium', surface: 'B', probe: 0, detail: 'basic' }],
    ['High preset', PRESETS.high, false, 0, { tier: 'H', composer: true, cockpitLow: false, csm: 'high', surface: 'H', probe: 1, detail: 'full' }],
    ['Ultra preset', PRESETS.ultra, false, 0, { tier: 'U', composer: true, cockpitLow: false, csm: 'ultra', surface: 'U', probe: 2, detail: 'full' }],
    ['Auto stage 0', automatic(false), false, 0, { tier: 'H', composer: true, cockpitLow: false, csm: 'auto', surface: 'H', probe: 1, detail: 'full' }],
    ['Auto stage 1', automatic(false), false, 1, { tier: 'H', composer: true, cockpitLow: false, csm: 'balanced', surface: 'H', probe: 1, detail: 'full' }],
    ['Auto stage 2', automatic(false), false, 2, { tier: 'L', composer: false, cockpitLow: true, csm: null, surface: 'B', probe: 0, detail: 'basic' }],
    ['rescue (SAFE_GRAPHICS)', SAFE_GRAPHICS, false, 0, { tier: 'R', composer: false, cockpitLow: true, csm: null, surface: 'R', probe: 0, detail: 'basic' }],
    ['phone, Auto', automatic(true), true, 0, { tier: 'P', composer: false, cockpitLow: true, csm: null, surface: 'P', probe: 0, detail: 'basic' }],
    ['phone, Auto stage 2', automatic(true), true, 2, { tier: 'P', composer: false, cockpitLow: true, csm: null, surface: 'P', probe: 0, detail: 'basic' }],
    ['phone, saved Ultra preset', PRESETS.ultra, true, 0, { tier: 'P', composer: false, cockpitLow: true, csm: null, surface: 'P', probe: 0, detail: 'basic' }],
    ['phone, rescue', SAFE_GRAPHICS, true, 0, { tier: 'R', composer: false, cockpitLow: true, csm: null, surface: 'R', probe: 0, detail: 'basic' }],
];

for (const [name, patch, lowPower, stage, expected] of EXPECTED) {
    check(`${name} resolves to ${expected.tier} (${RENDER_TIERS[expected.tier]})`, () => {
        for (const viaGovernor of [false, true]) {
            const { tier } = pipeline(patch, { lowPower, stage, viaGovernor });
            assert.deepEqual({
                tier: tier.tier,
                composer: tier.composer,
                cockpitLow: tier.cockpitLow,
                csm: tier.csm,
                surface: tier.surface,
                probe: tier.paint.probe,
                detail: tier.paint.detail,
            }, expected, `${name}${viaGovernor ? ' via the governor patch' : ''}`);
        }
    });
}

check('Auto stage 1 compiles what stage 0 does (W1.9: no relink mid-run); only the CSM profile name differs', () => {
    const stage0 = pipeline(automatic(false)).tier;
    for (const viaGovernor of [false, true]) {
        const { tier } = pipeline(automatic(false), { stage: 1, viaGovernor });
        assert.equal(tier.tier, 'H');
        assert.equal(tier.cockpitLow, false);
        assert.equal(tier.csm, 'balanced');
        assert.ok(sameRenderTier({ ...tier, csm: stage0.csm }, stage0), 'every other compiled field is stage 0\'s');
    }
});

check('manual presets ignore the Auto stage (setQuality resets it)', () => {
    for (const name of ['low', 'medium', 'high', 'ultra']) {
        const base = pipeline(PRESETS[name]).tier;
        for (const stage of [1, 2]) {
            assert.ok(sameRenderTier(pipeline(PRESETS[name], { stage }).tier, base), name);
        }
    }
});

check('isPhoneTier holds for P alone: on every row of the table, so phone R (SAFE_GRAPHICS on a phone) is R and the desktop tiers are not P', () => {
    for (const [name, patch, lowPower, stage, expected] of EXPECTED) {
        const { quality } = pipeline(patch, { lowPower, stage });
        assert.equal(isPhoneTier({ lowPower, quality }), expected.tier === 'P', name);
    }
    assert.equal(isPhoneTier({ lowPower: true, quality: pipeline(SAFE_GRAPHICS, { lowPower: true }).quality }), false, 'phone, rescue');
    assert.equal(isPhoneTier({ lowPower: true }), true, 'a phone with no quality yet');
    assert.equal(isPhoneTier(), false, 'no options: M');
});

check('isPhoneTier: a resolved tier (its letter or resolveRenderTier\'s result) wins over lowPower and the quality', () => {
    const phone = pipeline(automatic(true), { lowPower: true }).quality;
    for (const letter of Object.keys(RENDER_TIERS)) {
        assert.equal(isPhoneTier({ renderTier: letter, lowPower: true, quality: phone }), letter === 'P', `'${letter}' over a phone`);
        assert.equal(isPhoneTier({ renderTier: { tier: letter }, lowPower: false, quality: PRESETS.high }), letter === 'P', `{ tier: '${letter}' } over a desktop`);
    }
    const rescue = pipeline(SAFE_GRAPHICS, { lowPower: true });
    assert.equal(isPhoneTier({ renderTier: rescue.tier, lowPower: true, quality: phone }), false, 'a resolved phone R');
    assert.equal(isPhoneTier({ renderTier: pipeline(automatic(true), { lowPower: true }).tier }), true, 'a resolved P');
});

// ── Mirrors, over every combination of the inputs ─────────────────────────

const LOW_POWER = [false, true];
const POST_FX = [true, false, undefined];
const SHADOWS = ['off', 'low', 'high', undefined];
const AO = [true, false, undefined];
const STAGES = [0, 1, 2];
const CSM_QUALITY = ['low', 'medium', 'balanced', 'auto', 'high', 'ultra', 'bogus', undefined];

function* combinations() {
    for (const lowPower of LOW_POWER) {
        for (const postFx of POST_FX) {
            for (const shadows of SHADOWS) {
                for (const ao of AO) {
                    for (const autoStage of STAGES) {
                        for (const csmQuality of CSM_QUALITY) {
                            const quality = {};
                            if (postFx !== undefined) quality.postFx = postFx;
                            if (shadows !== undefined) quality.shadows = shadows;
                            if (ao !== undefined) quality.ao = ao;
                            if (csmQuality !== undefined) quality.csmQuality = csmQuality;
                            yield { lowPower, quality, autoStage };
                        }
                    }
                }
            }
        }
    }
}

const fakeGame = ({ lowPower, quality, autoStage }) => ({ lowPower, quality, autoQualityStage: autoStage });
let combos = 0;
for (const input of combinations()) {
    combos++;
    const tier = resolveRenderTier(input);
    const game = fakeGame(input);
    const composerRuns = !gameSkipsComposer(game);
    const gtao = composerRuns && Boolean(gameBuildsGtao(game));
    assert.equal(tier.cockpitLow, Boolean(gameCockpitLow(game)), `cockpitLow ${JSON.stringify(input)}`);
    assert.equal(tier.composer, composerRuns, `composer ${JSON.stringify(input)}`);
    if (input.quality.shadows !== 'off') {
        assert.equal(tier.tier === 'U', gtao, `U ⇔ GTAO ${JSON.stringify(input)}`);
    }
    if (tier.tier === 'M' || tier.tier === 'H') {
        // Stage 1 is H without the onboard defocus (a uniform: it sheds cost, links nothing).
        assert.equal(tier.tier === 'H' && input.autoStage === 0, Boolean(gameDefocusGate(game)), `H at stage 0 ⇔ defocus gate ${JSON.stringify(input)}`);
    }
    const csmName = normalizeQualityName(input.quality);
    const csmExpected = input.lowPower || input.quality.shadows === 'off' || csmDisabled.includes(csmName) ? null : csmName;
    assert.equal(tier.csm, csmExpected, `csm ${JSON.stringify(input)}`);
    assert.ok(Object.hasOwn(RENDER_TIERS, tier.tier));
    assert.equal(tier.surface, { R: 'R', P: 'P', L: 'B', M: 'B', H: 'H', U: 'U' }[tier.tier]);
    assert.equal(tier.paint.probe, { U: 2, H: 1 }[tier.tier] ?? 0);
    assert.equal(tier.paint.detail, tier.tier === 'U' || tier.tier === 'H' ? 'full' : 'basic');
    assert.ok(Object.isFrozen(tier.paint));
}
check(`${combos} input combinations match Game.js (cockpit tier, composer, GTAO ⇔ U, defocus ⇔ H at stage 0) and csm.js (profile)`, () => {
    assert.ok(combos > 1000);
});

check('csm.js profile names are the ones renderTier knows, and only "low" is disabled', () => {
    assert.deepEqual(csmProfileNames, ['low', 'medium', 'balanced', 'auto', 'high', 'ultra']);
    assert.deepEqual(csmDisabled, ['low']);
});

check('the U tier never uses the rival-rigidity alpha code path (M8): U only where GTAO runs', () => {
    for (const input of combinations()) {
        const tier = resolveRenderTier(input);
        if (tier.tier === 'M' || tier.tier === 'H') {
            assert.equal(gameBuildsGtao(fakeGame(input)) && !gameSkipsComposer(fakeGame(input)), false, JSON.stringify(input));
        }
    }
});

// ── API hygiene ──────────────────────────────────────────────────────────

function deepFreeze(value) {
    if (value && typeof value === 'object') {
        Object.values(value).forEach(deepFreeze);
        Object.freeze(value);
    }
    return value;
}

check('resolveRenderTier never mutates its input and tolerates missing fields', () => {
    const input = deepFreeze({ lowPower: false, quality: { ...PRESETS.ultra }, autoStage: 0 });
    assert.equal(resolveRenderTier(input).tier, 'U');
    assert.equal(resolveRenderTier().tier, 'M');
    assert.equal(resolveRenderTier({ quality: null }).tier, 'M');
    assert.equal(resolveRenderTier({ lowPower: true }).tier, 'P');
    assert.equal(resolveRenderTier({ quality: { shadows: 'high' }, autoStage: Number.NaN }).tier, 'H');
});

check('rescue at construction, then a preset: Game has no CSM controller, so csm stays null (csmBuilt)', () => {
    // Game builds the controller once, in the constructor, only with shadows on.
    assert.match(GAME, /this\.cascadedShadows = this\.quality\.shadows === 'off' \? null : createCascadedShadows\(/,
        'Game.js changed how it builds cascadedShadows: update csmBuilt in the wiring and this check');
    const atConstruction = pipeline(SAFE_GRAPHICS);
    const csmBuilt = atConstruction.quality.shadows !== 'off';
    assert.equal(csmBuilt, false);
    for (const name of ['medium', 'high', 'ultra']) {
        const { quality, autoStage } = pipeline(PRESETS[name]);
        const later = resolveRenderTier({ lowPower: false, quality, autoStage, csmBuilt });
        const withController = resolveRenderTier({ lowPower: false, quality, autoStage });
        assert.equal(later.csm, null, name);
        assert.equal(later.tier, withController.tier, `${name}: only the csm field changes`);
        assert.ok(withController.csm !== null && !sameRenderTier(later, withController), `${name}: a change the warm-up sees`);
    }
    assert.equal(resolveRenderTier({ quality: PRESETS.high, csmBuilt: true }).csm, 'high', 'csmBuilt true = the profile');
});

check('sameRenderTier compares every compiled field', () => {
    const high = pipeline(PRESETS.high).tier;
    assert.ok(sameRenderTier(high, pipeline(PRESETS.high).tier));
    assert.ok(!sameRenderTier(high, pipeline(PRESETS.ultra).tier));
    assert.ok(!sameRenderTier(high, { ...high, cockpitLow: true }));
    assert.ok(!sameRenderTier(high, { ...high, csm: 'auto' }));
    assert.ok(!sameRenderTier(high, { ...high, paint: { probe: 1, detail: 'basic' } }));
    assert.ok(sameRenderTier(null, null));
    assert.ok(!sameRenderTier(high, null));
});

// ── U0 contract modules are leaves ───────────────────────────────────────

// Car wave 4: the framing and the halo tubes read the generated P26 boot
// module (data only, no imports of its own: the selftest's globals check
// below loads it too).
const U0_MODULES = {
    'renderTier.js': [],
    'cameraModel.js': [],
    'tunnelLight.js': [],
    'haloOccluders.js': ['./carBoot.generated.js', './cockpitFraming.js'],
    'haloFit.js': ['./cockpitFraming.js', './haloOccluders.js'],
    'cockpitFraming.js': ['./carBoot.generated.js'],
    'carBoot.generated.js': [],
};
const importsOf = (file) => [...read(`resources/js/game/${file}`).matchAll(/^\s*(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);

check('U0 contract modules import nothing but the framing constants and each other (no three.js, no sim)', () => {
    for (const [file, allowed] of Object.entries(U0_MODULES)) {
        assert.deepEqual(importsOf(file).sort(), [...allowed].sort(), file);
        // JSDoc import() types live in comments and load nothing.
        const code = read(`resources/js/game/${file}`).replace(/\/\*[\s\S]*?\*\//g, '');
        assert.doesNotMatch(code, /\bimport\s*\(/, `${file}: dynamic import`);
    }
});

check('the deterministic simulation imports no U0 module', () => {
    const simulation = ['sim.js', 'physics.js', 'race.js', 'autopilot.js', 'track.js', 'collisions.js', 'random.js'];
    for (const file of simulation) {
        for (const specifier of importsOf(file)) {
            assert.ok(!/renderTier|cameraModel|tunnelLight|haloOccluders|haloFit/.test(specifier), `${file} imports ${specifier}`);
        }
    }
});

const globalsBefore = new Set(Object.getOwnPropertyNames(globalThis));
await Promise.all(['cameraModel.js', 'tunnelLight.js', 'haloOccluders.js', 'haloFit.js'].map((file) => import(`../../resources/js/game/${file}`)));
check('loading the U0 modules touches no globals', () => {
    const added = Object.getOwnPropertyNames(globalThis).filter((key) => !globalsBefore.has(key));
    assert.deepEqual(added, []);
});

console.log(`\nRender tier: ${checks} checks passed.`);
