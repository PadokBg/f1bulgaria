/**
 * What the old, lighter release left in the player's browser and the first
 * start of this one must not carry on (firstRun.js refitOldSave):
 *
 * - a saved „Високо“ or „Ултра“ goes to „Авто“ once; „Средно“, „Ниско“,
 *   „Авто“ and every other setting stay; `form` in the settings proves it, so
 *   a level picked afterwards is kept;
 * - the old rescue mark goes; a device whose driver refuses the new shaders
 *   too has one failed start, as a new player has, and starts in the rescue
 *   look from then on;
 * - missing, throwing and full storage, damaged settings, no window (SSR).
 *
 *   node scripts/game/old-settings-selftest.mjs
 *
 * The page cannot be imported in Node: its own functions are cut out of the
 * source and run here, in the page's order. A rename there turns this red.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as firstRun from '../../resources/js/game/firstRun.js';
import { decideRecovery, initialRecoveryState } from '../../resources/js/game/recoveryPolicy.js';

const { SAFE_GRAPHICS_MARK, SETTINGS_FORM, refitOldSave, settingsPredateRelease } = firstRun;
const SETTINGS = 'padok-game-settings';
const RESCUE = 'padok-game-safe-graphics';
const KEYS = { settingsKey: SETTINGS, safeGraphicsKey: RESCUE };

/** A localStorage of its own; `quota` = the most characters it holds. */
const storageOf = (entries = {}, { quota = Infinity } = {}) => {
    const store = new Map(Object.entries(entries));
    const used = () => [...store].reduce((sum, [key, value]) => sum + key.length + value.length, 0);

    return {
        store,
        writes: 0,
        getItem(key) { return store.has(key) ? store.get(key) : null; },
        setItem(key, value) {
            this.writes += 1;
            const before = store.has(key) ? key.length + store.get(key).length : 0;
            if (used() - before + key.length + String(value).length > quota) {
                throw new Error('QuotaExceededError');
            }
            store.set(key, String(value));
        },
        removeItem(key) { store.delete(key); },
    };
};
const refit = (entries, options) => {
    const storage = storageOf(entries, options);
    assert.equal(refitOldSave(storage, KEYS), undefined);

    return storage;
};
const settingsOf = (storage) => JSON.parse(storage.getItem(SETTINGS));

let checks = 0;
const check = (name, body) => {
    try {
        body();
        checks += 1;
    } catch (error) {
        error.message = `${name}: ${error.message}`;
        throw error;
    }
};

// Production b5497a08 saved these eight keys.
const OLD = { camera: 'onboard', muted: false, volume: 0.35, quality: 'ultra', motionBlur: false, weather: 'wet', compactHud: true, radioVoice: false };

check('the old level: the two heavy ones go to „Авто“, the rest of the settings stays', () => {
    for (const [before, after] of [['ultra', 'auto'], ['high', 'auto'], ['medium', 'medium'], ['low', 'low'], ['auto', 'auto'], [7, 7], [null, null]]) {
        const storage = refit({ [SETTINGS]: JSON.stringify({ ...OLD, quality: before }), other: 'x' });
        assert.deepEqual(settingsOf(storage), { ...OLD, quality: after, form: SETTINGS_FORM }, String(before));
        assert.equal(storage.getItem('other'), 'x');
        assert.equal(settingsPredateRelease(storage.getItem(SETTINGS)), true, 'still a player of the old game, not a newcomer');
    }
    // Later saves without the mark (the builds between the two releases).
    assert.deepEqual(settingsOf(refit({ [SETTINGS]: '{"quality":"high","brakeCue":true}' })), { quality: 'auto', brakeCue: true, form: SETTINGS_FORM });
    assert.deepEqual(settingsOf(refit({ [SETTINGS]: '{}' })), { form: SETTINGS_FORM }, 'no level is made up');
});

check('once: a save with the mark is never touched again', () => {
    for (const quality of ['ultra', 'high', 'auto']) {
        for (const form of [SETTINGS_FORM, SETTINGS_FORM + 1]) {
            const raw = JSON.stringify({ ...OLD, quality, form });
            const storage = refit({ [SETTINGS]: raw });
            assert.equal(storage.getItem(SETTINGS), raw);
            assert.equal(storage.writes, 0);
        }
    }
    for (const form of [1, null, 'x', '2', true, [3], {}]) {
        assert.equal(settingsOf(refit({ [SETTINGS]: JSON.stringify({ quality: 'ultra', form }) })).quality, 'auto', `no mark: ${JSON.stringify(form)}`);
    }
});

check('nothing saved, damaged settings and blocked storage: nothing is written, nothing throws', () => {
    const empty = refit({});
    assert.equal(empty.store.size, 0, 'a new player gets the mark with his first save');
    for (const raw of ['', 'null', '[]', '5', '"x"', '{', 'undefined', '\u0000', '[{"quality":"ultra"}]']) {
        const storage = refit({ [SETTINGS]: raw, [RESCUE]: '1' });
        assert.equal(storage.getItem(SETTINGS), raw, `left to the page: ${raw}`);
        assert.equal(storage.getItem(RESCUE), null, 'the old rescue mark goes all the same');
    }
    const denied = () => { throw new Error('SecurityError'); };
    for (const storage of [null, undefined, {}, { getItem: denied, setItem: denied, removeItem: denied }]) {
        assert.doesNotThrow(() => refitOldSave(storage, KEYS));
    }
    const readOnly = { getItem: (key) => (key === RESCUE ? '1' : '{"quality":"ultra"}'), setItem: denied, removeItem: denied };
    assert.doesNotThrow(() => refitOldSave(readOnly, KEYS));
    // Full to the last character: the settings are kept whole.
    const raw = JSON.stringify(OLD);
    const full = refit({ [SETTINGS]: raw }, { quota: SETTINGS.length + raw.length });
    assert.equal(full.getItem(SETTINGS), raw);
});

check('the rescue mark: the old one goes, the one of this release stays', () => {
    assert.notEqual(SAFE_GRAPHICS_MARK, '1');
    for (const raw of [undefined, JSON.stringify(OLD), JSON.stringify({ ...OLD, form: SETTINGS_FORM })]) {
        const settings = raw === undefined ? {} : { [SETTINGS]: raw };
        assert.equal(refit({ ...settings, [RESCUE]: '1' }).getItem(RESCUE), null);
        assert.equal(refit({ ...settings, [RESCUE]: SAFE_GRAPHICS_MARK }).getItem(RESCUE), SAFE_GRAPHICS_MARK);
    }
});

// ── The page's own code ─────────────────────────────────────────────────────
const page = readFileSync(new URL('../../resources/js/Pages/Game/Index.vue', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const cut = (from, to) => {
    const start = page.indexOf(from);
    const end = page.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `not found in the page: ${from}`);

    return page.slice(start, end + to.length);
};
const REFIT = 'try {\n    refitOldSave(window.localStorage';
const pageCode = [
    cut("const SETTINGS_KEY = '", '\n'),
    cut('const DEFAULT_SETTINGS = Object.freeze({', '\n});'),
    'const settings = ref({ ...DEFAULT_SETTINGS });',
    cut('const QUALITY_OPTIONS = [', '\n];'),
    cut('const SAFE_GRAPHICS = {', '\n'),
    cut("const SAFE_GRAPHICS_KEY = '", '\n'),
    cut('const readSafeGraphics = () => {', '\n};'),
    cut('const rememberSafeGraphics = () => {', '\n};'),
    cut('const forgetSafeGraphics = () => {', '\n};'),
    cut(REFIT, '\n}\n'),
    cut('const safeGraphics = ref(', '\n'),
    // Only the level is read here; old-player-selftest reads every setting.
    "const isValidSetting = (key, value) => key === 'quality' && QUALITY_OPTIONS.some((opt) => opt.v === value);",
    cut('const loadSettings = () => {', '\n};'),
    cut('const saveSettings = () => {', '\n};'),
    'const applyQuality = () => {};',
    cut('const setQualityPreset = (preset) => {', '\n};'),
    cut('const useSafeGraphics = (reason) => {', '\n};'),
    'return { settings, safeGraphics, loadSettings, saveSettings, setQualityPreset, useSafeGraphics };',
].join('\n');
/** One visit: the page's setup and its onMounted read, on this storage. */
const visit = (storage) => {
    const window = { get localStorage() { if (storage === null) { throw new Error('SecurityError'); } return storage; } };
    const opened = new Function('window', 'ref', 'refitOldSave', 'SETTINGS_FORM', 'SAFE_GRAPHICS_MARK', pageCode)(
        window, (value) => ({ value }), refitOldSave, SETTINGS_FORM, SAFE_GRAPHICS_MARK,
    );
    opened.loadSettings();

    return opened;
};
/** „Карай“ on a device whose driver refuses the shaders of every look but the rescue one: how many starts fail. */
const failedStarts = (opened) => {
    let state = initialRecoveryState();
    let failed = 0;
    while (!opened.safeGraphics.value) {
        failed += 1;
        assert.ok(failed < 5, 'a loop of failed starts');
        const outcome = decideRecovery(state, { reason: 'shader_failed', at: 1_000 * failed, safeGraphics: opened.safeGraphics.value });
        state = outcome.state;
        assert.equal(outcome.decision.action, 'safe_retry');
        opened.useSafeGraphics('shader_failed');
    }

    return failed;
};

check('the page refits before it reads the rescue mark and the settings, and before a Game exists', () => {
    const refitAt = page.indexOf(REFIT);
    assert.equal(page.split('refitOldSave(').length, 2, 'called once');
    for (const later of ['const safeGraphics = ref(readSafeGraphics());', '\n    loadSettings();', 'new Game(']) {
        assert.ok(page.indexOf(later) > refitAt, later);
    }
    assert.ok(page.indexOf('const SAFE_GRAPHICS_KEY = ') < refitAt, 'its keys are there');
    assert.equal(page.match(/\bsetItem\(SETTINGS_KEY/g).length, 1, 'one save of the settings, with the mark');
});

check('visits: „Авто“ at the first start, and „Ултра“ chosen afterwards is kept for ever', () => {
    const storage = storageOf({ [SETTINGS]: JSON.stringify(OLD) });
    const first = visit(storage);
    assert.equal(first.settings.value.quality, 'auto', 'the lobby shows „Авто“');
    first.setQualityPreset('ultra');
    first.saveSettings();
    for (let round = 0; round < 3; round += 1) {
        const next = visit(storage);
        assert.equal(next.settings.value.quality, 'ultra');
        next.saveSettings();
    }
    assert.equal(settingsOf(storage).form, SETTINGS_FORM);

    const newcomer = storageOf();
    visit(newcomer);
    assert.equal(newcomer.store.size, 0);
    const opened = visit(newcomer);
    opened.setQualityPreset('high');
    opened.saveSettings();
    assert.equal(settingsOf(newcomer).form, SETTINGS_FORM, 'the mark comes with the first save');
    assert.equal(visit(newcomer).settings.value.quality, 'high');
});

check('visits: a device that fails again has one failed start, like a new player, and then the rescue look', () => {
    const cases = {
        'a new player': {},
        'the old mark and old settings': { [RESCUE]: '1', [SETTINGS]: JSON.stringify(OLD) },
        'the old mark alone': { [RESCUE]: '1' },
        'the old mark and damaged settings': { [RESCUE]: '1', [SETTINGS]: '{' },
    };
    for (const [name, entries] of Object.entries(cases)) {
        // Settings that never get saved again are the hardest case.
        const storage = storageOf(entries);
        const first = visit(storage);
        assert.equal(first.safeGraphics.value, false, `${name}: the new shaders get their try`);
        assert.equal(failedStarts(first), 1, name);
        for (let round = 0; round < 3; round += 1) {
            assert.equal(failedStarts(visit(storage)), 0, `${name}: remembered`);
        }
    }

    // The new shaders work: the look is the normal one from the first visit on.
    const cured = storageOf({ [RESCUE]: '1' });
    visit(cured);
    assert.equal(visit(cured).safeGraphics.value, false);

    // A level picked by hand still ends the rescue look, as before.
    const picked = storageOf({ [RESCUE]: SAFE_GRAPHICS_MARK });
    const opened = visit(picked);
    assert.equal(opened.safeGraphics.value, true);
    opened.setQualityPreset('medium');
    assert.equal(picked.getItem(RESCUE), null);
});

check('visits: blocked storage and no window at all', () => {
    const blocked = visit(null);
    assert.equal(blocked.settings.value.quality, 'auto');
    assert.equal(failedStarts(blocked), 1, 'the rescue look lasts for the visit');
    assert.doesNotThrow(() => blocked.saveSettings());
    // SSR runs the setup without a window (the read in onMounted never runs there).
    const ssr = new Function('ref', 'refitOldSave', 'SETTINGS_FORM', 'SAFE_GRAPHICS_MARK', pageCode)(
        (value) => ({ value }), refitOldSave, SETTINGS_FORM, SAFE_GRAPHICS_MARK,
    );
    assert.equal(ssr.safeGraphics.value, false);
});

console.log(`old-settings: OK (${checks} checks)`);
