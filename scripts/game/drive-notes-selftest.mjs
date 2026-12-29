/**
 * Step 7 W5 (PAGE): GameDriveNotes.vue, what shows over the running car, with its three parts and lapTargets.js.
 *
 *   W5.12  the hotlap's toast for 5 s, in a live region that is there before the text; the reaction from lights out to the
 *          first press of a throttle key, by the key's own time stamp: never a held key's repeat, a late press, a shift
 *          key of the manual box, a phone, or a game that was taken away under its lights.
 *   W5.5   the lite-mode offer: either answer is kept under the page's key and hides it, a yes starts the lite mode, and a
 *          dialog, the capture mode or another game clears it from the stage.
 *   The page's side of the chunk: what the parts take from lapTargets.js is exported by Index.vue's own module (Rollup
 *   would fold the page out of the Vite manifest otherwise), and the page mounts the part after „Карай“.
 *   W5.4   GamePauseSheet.vue over a run rebuilt after a lost context: it says that the run starts over, never that it
 *          waits where the player left it. (When the page holds such a run is page-rebuild-selftest's.)
 *
 * The components are compiled from their SFCs and mounted on Vue's custom renderer with plain objects as the host
 * (lobby-components-selftest's method), a stub page and a fake clock. CPU only: no browser, no build.
 *
 *   node scripts/game/drive-notes-selftest.mjs
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { RECOVERY_COPY } from '../../resources/js/game/failureCopy.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PARTS = ['GameHotlapToast', 'GameReactionReadout', 'GameLiteOffer'];
const sourceOf = (name) => readFileSync(join(root, 'resources/js/Components/Game', `${name}.vue`), 'utf8');

const require = createRequire(import.meta.url);
const { compileScript, parse } = await import('vue/compiler-sfc');
const { createRenderer, h, nextTick, ref, shallowRef } = await import('vue');
const vueUrl = pathToFileURL(require.resolve('vue')).href;

let checks = 0;
async function check(name, test) {
    try {
        await test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
}

/** One clock for performance.now(), the timers and the key events. */
const clock = { now: 10_000, timers: new Map(), serial: 0 };
const pass = async (ms) => {
    const end = clock.now + ms;
    for (;;) {
        const due = [...clock.timers].filter(([, timer]) => timer.at <= end).sort(([, a], [, b]) => a.at - b.at)[0];
        if (!due) {
            break;
        }
        clock.timers.delete(due[0]);
        clock.now = due[1].at;
        due[1].work();
    }
    clock.now = end;
    await nextTick();
};
const stored = new Map();
let storageFull = false;
const keyListeners = new Set();
Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => clock.now } });
globalThis.window = {
    setTimeout: (work, ms) => {
        clock.serial += 1;
        clock.timers.set(clock.serial, { at: clock.now + ms, work });
        return clock.serial;
    },
    clearTimeout: (id) => clock.timers.delete(id),
    addEventListener: (type, listener) => type === 'keydown' && keyListeners.add(listener),
    removeEventListener: (type, listener) => keyListeners.delete(listener),
    localStorage: {
        setItem: (key, value) => {
            if (storageFull) {
                throw new Error('QuotaExceededError');
            }
            stored.set(key, value);
        },
    },
};
const press = async (code, options = {}) => {
    for (const listener of keyListeners) {
        listener({ code, repeat: false, timeStamp: clock.now, ...options });
    }
    await nextTick();
};

const dir = mkdtempSync(join(tmpdir(), 'drive-notes-'));
/** An SFC compiled as the client build compiles it; `@/…` imports point at files. */
async function component(name) {
    const { descriptor, errors } = parse(sourceOf(name), { filename: `${name}.vue` });
    assert.deepEqual(errors, [], `${name}.vue parses`);
    const code = compileScript(descriptor, { id: name, inlineTemplate: true }).content
        .replace(/from ['"]vue['"]/g, `from '${vueUrl}'`)
        .replace(/from ['"]@\/game\/([\w.-]+\.js)['"]/g, (_, file) => `from '${pathToFileURL(join(root, 'resources/js/game', file)).href}'`)
        .replace(/from ['"]@\/Components\/Game\/(\w+)\.vue['"]/g, (_, child) => `from '${pathToFileURL(join(dir, `${child}.mjs`)).href}'`);
    assert.doesNotMatch(code, /from ['"]@\//, `${name}: no other alias import`);
    writeFileSync(join(dir, `${name}.mjs`), code);
    return (await import(pathToFileURL(join(dir, `${name}.mjs`)).href)).default;
}

const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null });
const renderer = createRenderer({
    createElement: (type) => node(type),
    createText: (text) => node('#text', text),
    createComment: () => node('#comment'),
    setText: (target, text) => {
        target.text = text;
    },
    setElementText: (target, text) => {
        target.children = [node('#text', text)];
    },
    insert: (child, parent, anchor = null) => {
        const at = anchor === null ? -1 : parent.children.indexOf(anchor);
        child.parent = parent;
        parent.children.splice(at < 0 ? parent.children.length : at, 0, child);
    },
    remove: (child) => {
        child.parent.children.splice(child.parent.children.indexOf(child), 1);
        child.parent = null;
    },
    patchProp: (target, key, previous, next) => {
        target.props[key] = next;
    },
    parentNode: (target) => target.parent,
    nextSibling: (target) => target.parent?.children[target.parent.children.indexOf(target) + 1] ?? null,
});
const textOf = (target) => target.text + target.children.map(textOf).join('');
const all = (target, test) => [...(test(target) ? [target] : []), ...target.children.flatMap((child) => all(child, test))];

try {
    for (const name of PARTS) {
        await component(name);
    }
    const GameDriveNotes = await component('GameDriveNotes');

    /** The part on a stub page: the refs Index.vue provides, and the exposed handle the page calls. */
    const mount = (over = {}) => {
        const calls = [];
        const page = {
            activeDialog: ref(null),
            capture: ref(null),
            game: shallowRef({ name: 'a game' }),
            hotlapAvailable: ref(true),
            isMobile: ref(false),
            launchLights: ref(null),
            LITE_OFFER_KEY: 'the-page-key',
            pauseMenuOpen: ref(false),
            replaying: ref(false),
            settings: ref({ hotlap: true }),
            startLiteMode: () => calls.push('startLiteMode'),
            transmission: ref('auto'),
            ...over,
        };
        const host = node('#root');
        const handle = ref(null);
        const app = renderer.createApp({ setup: () => () => h(GameDriveNotes, { ref: handle }) });
        const warnings = [];
        app.config.warnHandler = (message) => warnings.push(message);
        app.provide('padok-game-page', page);
        app.mount(host);
        assert.deepEqual(warnings, [], 'mounts without a Vue warning');
        return {
            page, calls, handle, host,
            shown: () => textOf(host).replace(/\s+/g, ' ').trim(),
            regions: () => all(host, (target) => target.props.role === 'status'),
            alert: () => all(host, (target) => target.props.role === 'alert')[0],
            offered: () => all(host, (target) => target.props.role === 'alert').length === 1, // not the node: a failed check would print Vue's whole tree
            button: (label) => all(host, (target) => target.type === 'button' && textOf(target).trim() === label)[0],
            lights: async (...states) => {
                for (const state of states) {
                    page.launchLights.value = state;
                }
                await nextTick();
            },
            unmount: () => app.unmount(),
        };
    };

    await check('the toast: in a region that was there before it, for 5 s; a new lap starts them over', async () => {
        const notes = mount();
        assert.equal(notes.regions().length, 2, 'the toast’s and the readout’s regions, both empty');
        assert.equal(notes.shown(), '');
        notes.handle.value.showLap({ lapMs: 89_500, deltaMs: -500 });
        await nextTick();
        assert.equal(textOf(notes.regions()[0]).replace(/\s+/g, ' ').trim(), '1:29.500 −0,500');
        await pass(4000);
        notes.handle.value.showLap({ lapMs: 90_250, deltaMs: 750 });
        await pass(4900);
        assert.match(notes.shown(), /^1:30\.250 \+0,750$/);
        await pass(200);
        assert.equal(notes.shown(), '');
        assert.equal(notes.regions().length, 2, 'the regions stay');
        notes.page.settings.value.hotlap = false;
        await nextTick();
        assert.equal(notes.regions().length, 1, 'switched off: no toast region');
        notes.unmount();
    });

    await check('the reaction: the first throttle key after lights out, by its own time stamp, once, for 5 s', async () => {
        const notes = mount({ hotlapAvailable: ref(false) });
        await notes.lights(1, 2, 3, 4, 5, null);
        await pass(400);
        await press('ArrowLeft');
        assert.equal(notes.shown(), '', 'steering is no start');
        await press('ArrowUp', { timeStamp: clock.now - 190 });
        assert.equal(notes.shown(), 'Реакция 0,21 с', 'when it was pressed, not when it was read');
        await press('ArrowUp');
        assert.equal(notes.shown(), 'Реакция 0,21 с');
        await pass(5000);
        assert.equal(notes.shown(), '');

        await notes.lights(1, 5, null);
        await pass(300);
        await press('KeyW');
        assert.equal(notes.shown(), 'Реакция 0,30 с', 'W drives an automatic box');
        notes.unmount();
    });

    await check('no reaction: a held key, a late press, a restart, W in a manual box, no lights, a game gone under its lights, a phone', async () => {
        const notes = mount({ hotlapAvailable: ref(false) });
        await notes.lights(5, null);
        await pass(30);
        await press('ArrowUp', { repeat: true });
        await pass(300);
        await press('ArrowUp');
        assert.equal(notes.shown(), '', 'held through the lights');

        await notes.lights(5, null);
        await pass(2500);
        await press('ArrowUp');
        assert.equal(notes.shown(), '', 'pressed much later');

        await notes.lights(0, null);
        await pass(300);
        await press('ArrowUp');
        assert.equal(notes.shown(), '', 'no lamp was lit (a solo start)');

        await notes.lights(5, null);
        await pass(300);
        await notes.lights(0);
        await press('ArrowUp');
        assert.equal(notes.shown(), '', 'R before the press: the next start is another one');
        await notes.lights(null);

        notes.page.transmission.value = 'manual';
        await notes.lights(5, null);
        await pass(300);
        await press('KeyW');
        assert.equal(notes.shown(), '', 'W shifts up there');
        await press('ArrowUp');
        assert.equal(notes.shown(), 'Реакция 0,30 с', 'and ↑ is the throttle');
        await pass(5000);

        await notes.lights(3);
        notes.page.game.value = null;
        await notes.lights(null);
        await pass(300);
        await press('ArrowUp');
        assert.equal(notes.shown(), '', 'a quit or a lost context under the lights');
        notes.unmount();
        assert.equal(keyListeners.size, 0, 'the key listener goes with the part');

        const phone = mount({ isMobile: ref(true), hotlapAvailable: ref(false) });
        assert.equal(phone.regions().length, 0);
        await phone.lights(5, null);
        await pass(300);
        await press('ArrowUp');
        assert.equal(phone.shown(), '');
        phone.unmount();
    });

    await check('the lite offer: an alert with two answers, both kept; a yes starts the lite mode', async () => {
        for (const [label, kept, started] of [['Пробвай лекия режим', 'yes', ['startLiteMode']], ['Не сега', 'no', []]]) {
            stored.clear();
            const notes = mount();
            assert.equal(notes.offered(), false);
            notes.handle.value.offerLiteMode();
            await nextTick();
            assert.match(notes.alert().props.class, /\bpointer-events-auto\b/, 'the column lets taps through, the offer takes them');
            notes.button(label).props.onClick();
            await nextTick();
            assert.equal(notes.offered(), false, 'it goes with the answer');
            assert.equal(stored.get('the-page-key'), kept);
            assert.deepEqual(notes.calls, started);
            notes.unmount();
        }
        storageFull = true;
        const notes = mount();
        notes.handle.value.offerLiteMode();
        await nextTick();
        notes.button('Пробвай лекия режим').props.onClick();
        await nextTick();
        assert.deepEqual(notes.calls, ['startLiteMode'], 'a full storage loses the answer, not the click');
        assert.equal(notes.offered(), false);
        storageFull = false;
        notes.unmount();
    });

    await check('the offer: not under a dialog, the pause sheet or a replay; nothing in an ad’s frame; another game starts clean', async () => {
        const notes = mount();
        notes.handle.value.offerLiteMode();
        notes.handle.value.showLap({ lapMs: 89_500, deltaMs: 0 });
        notes.page.activeDialog.value = 'result';
        await nextTick();
        assert.equal(notes.offered(), false, 'the offer waits behind the result');
        notes.page.activeDialog.value = null;
        for (const [name, label] of [['pauseMenuOpen', 'the pause sheet: Shift+Tab must not reach it behind the overlay'], ['replaying', 'a replay']]) {
            notes.page[name].value = true;
            await nextTick();
            assert.equal(notes.offered(), false, label);
            notes.page[name].value = false;
            await nextTick();
            assert.equal(notes.offered(), true, `back after ${label}`);
        }
        notes.page.capture.value = { format: 'story' };
        await nextTick();
        assert.equal(notes.shown(), '', 'K: the frame is for the ad');
        notes.page.capture.value = null;
        notes.page.game.value = null;
        await nextTick();
        notes.page.game.value = { name: 'the next game' };
        await nextTick();
        assert.equal(notes.offered(), false);
        assert.equal(notes.shown(), '');
        notes.unmount();
    });

    await check('the pause sheet: a rebuilt run starts over, and the sheet says so; a paused one waits where it was left', async () => {
        const GamePauseSheet = await component('GamePauseSheet');
        const resumed = [];
        const page = {
            ...Object.fromEntries(['confirmAction', 'selectControlMode', 'setFlickerSafe', 'setHotlap', 'setManualThrottle', 'toggleCamera', 'toggleMuted'].map((name) => [name, () => {}])),
            ...Object.fromEntries(['autoThrottleActive', 'cockpitAllowed', 'flickerSafeShown', 'flickerSafeValue', 'hotlapAvailable', 'isMobile'].map((name) => [name, ref(false)])),
            armedAction: ref(null),
            controlMode: ref('buttons'),
            flickerSafeHint: ref(''),
            GameIcon: { render: () => null },
            pauseMenuOpen: ref(true),
            pauseReason: ref('user'),
            pauseResumeButton: ref(null),
            resumeDriving: (backToImmersive) => resumed.push(backToImmersive),
            selectedTrack: ref({ slug: 'monza' }),
            settings: ref({ camera: 'chase', muted: false, radioVoice: true, hotlap: false }),
            telemetry: shallowRef({ raceTotalLaps: 0 }),
            trackNameBg: () => 'Монца',
        };
        const host = node('#root');
        const app = renderer.createApp(GamePauseSheet);
        const warnings = [];
        app.config.warnHandler = (message) => warnings.push(message);
        app.provide('padok-game-page', page);
        app.mount(host);
        assert.deepEqual(warnings, []);
        const hint = () => textOf(all(host, (target) => target.props.id === 'pause-hint')[0]).replace(/\s+/g, ' ').trim();
        const buttons = () => all(host, (target) => target.type === 'button');
        const labels = () => buttons().map((button) => textOf(button).trim());

        assert.equal(hint(), 'Обиколката те чака точно където я остави. „Продължи“ брои до три.');
        page.telemetry.value = { raceTotalLaps: 3 };
        await nextTick();
        assert.equal(hint(), 'Състезанието те чака точно където го остави. „Продължи“ брои до три.');
        // The new Game has sent no telemetry yet: the sheet does not know a race from a lap, and need not.
        page.telemetry.value = { raceTotalLaps: 0 };
        page.pauseReason.value = 'rebuilt';
        await nextTick();
        assert.equal(hint(), `${RECOVERY_COPY.rebuilt} „Продължи“ брои до три.`, 'the words of the stage’s own note, which stands behind the sheet');
        assert.ok(!labels().includes('Карай без цял екран'));
        buttons().find((button) => textOf(button).trim() === 'Продължи').props.onClick();
        assert.deepEqual(resumed, [true]);
        page.pauseReason.value = 'fullscreen';
        await nextTick();
        assert.ok(labels().includes('Карай без цял екран'), 'a run left with the full screen may go on in the window');
        app.unmount();
    });
} finally {
    rmSync(dir, { recursive: true, force: true });
}

await check('Index.vue exports what the parts take from lapTargets.js, mounts them after „Карай“, and calls what they expose', () => {
    const page = readFileSync(join(root, 'resources/js/Pages/Game/Index.vue'), 'utf8');
    const firstScript = page.slice(0, page.indexOf('<script setup>'));
    const taken = new Set([...PARTS, 'GameDriveNotes'].flatMap((name) => [...sourceOf(name).matchAll(/import \{([^}]*)\} from '@\/game\/lapTargets\.js';/g)].flatMap(([, names]) => names.split(',').map((entry) => entry.trim()))));
    const exported = firstScript.match(/^export \{([^}]*)\} from '@\/game\/lapTargets\.js';$/m)?.[1].split(',').map((entry) => entry.trim()) ?? [];
    assert.deepEqual([...exported].sort(), [...taken].sort(), 'one name short and the build folds the page out of the manifest');
    assert.match(page, /<GameDriveNotes v-if="lazyPartsWanted" ref="driveNotes" \/>/);
    assert.match(page, /driveNotes\.value\?\.offerLiteMode\(\)/);
    assert.match(page, /driveNotes\.value\.showLap\(/);
    const wanted = sourceOf('GameDriveNotes').match(/const \{([^}]*)\} = inject\('padok-game-page'\);/)[1].split(',').map((entry) => entry.trim()).filter(Boolean);
    const provided = page.slice(page.indexOf("provide('padok-game-page', {"), page.indexOf('\n});', page.indexOf("provide('padok-game-page', {")));
    for (const name of wanted) {
        assert.match(provided, new RegExp(`\\b${name}\\b`), `the page provides ${name}`);
    }
});

console.log(`Drive notes: ${checks} checks passed.`);
