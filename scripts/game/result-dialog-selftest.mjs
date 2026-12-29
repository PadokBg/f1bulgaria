/**
 * The solo result (step 7 W5.11, W5.12, W6.9–W6.11) and the podium's numbers:
 * GameResultDialog.vue and GamePodiumDialog.vue compiled from their SFCs, with
 * the real share bar and the real analysis, and mounted under a stand-in for
 * what the page provides:
 *
 * - a page that hands over none of the W5 names still gets the dialog,
 *   without the new parts and without a Vue warning;
 * - the prediction line: on a desktop in the footer's last row, a player's
 *   beside „Мнение за играта“, a guest's alone; on a phone the end of the
 *   body; nothing without an open round;
 * - a phone's pinned actions are one row of 44 px, by the buttons' own widths
 *   in the page's font, from 844 × 390 down to an iPhone SE's turned stage;
 *   they never scroll on their own;
 * - the share bar is the one share entry, and a player's begins with
 *   „Предизвикай приятел“;
 * - the analysis measures against the ghost of the Times tab: one difference,
 *   to the thousandth, in both; its colour goes by its sign;
 * - the tabs: aria-controls, one panel named by the open tab, ← and →;
 * - the hotlap switch: only where the page offers it, through its setHotlap,
 *   with the pause sheet's copy;
 * - the first focus stays on the next lap;
 * - what waits for the sign-in: this time, a faster one, or none, and the
 *   buttons promise no more; the way in once the session has ended.
 *
 * And what the page itself writes, cut from Index.vue (page-rebuild-selftest's
 * method) and run with the real formatters: the result's target line, who
 * leads with what, whose lap is the first place, the pre-start's focus, the
 * podium's gaps, the race tower, the ghost's name.
 *
 *   node scripts/game/result-dialog-selftest.mjs [another Index.vue]
 *
 * The mount is Vue's custom renderer with plain objects as the host, as in
 * lobby-components-selftest: the laptop that runs this has no DOM.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const COMPONENTS = 'resources/js/Components/Game';
const HOTLAP_TITLE = 'Обиколка след обиколка';
const HOTLAP_HINT = 'Без екрана с резултата: времето излиза горе и следващата обиколка тръгва веднага.';
// What the dialog takes for W5; an older page provides none of these.
const NEW_NAMES = ['GamePredictionLine', 'predictionCta', 'hotlapAvailable', 'setHotlap'];
const MINUS = '\u2212';
const NBSP = '\u00a0';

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

const sourceOf = (path) => readFileSync(join(root, path), 'utf8');
const dialogSource = sourceOf(`${COMPONENTS}/GameResultDialog.vue`);
const pageSource = readFileSync(process.argv[2] ?? join(root, 'resources/js/Pages/Game/Index.vue'), 'utf8');
const withoutComments = (code) => code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/<!--[\s\S]*?-->/g, '');
/** The names the dialog takes from the page, over all its inject() calls. */
const takenNames = [...withoutComments(dialogSource).matchAll(/const \{([^}]*)\} = inject\('padok-game-page'\);/g)]
    .flatMap((match) => match[1].split(',').map((name) => name.trim()).filter(Boolean));

const require = createRequire(import.meta.url);
const { parse, compileScript } = await import('vue/compiler-sfc');
const { computed, createRenderer, h, nextTick, ref, shallowRef } = await import('vue');
const gameModule = (name) => pathToFileURL(join(root, 'resources/js/game', name)).href;
const { bgGap, bgSeconds } = await import(gameModule('bgFormat.js'));
const { formatDelta, formatLapTime } = await import(gameModule('format.js'));
const { OFFICIAL_GHOST_NAME, targetLabel } = await import(gameModule('lapTargets.js'));
const vueUrl = pathToFileURL(require.resolve('vue')).href;

const dir = mkdtempSync(join(tmpdir(), 'result-dialog-'));
const previousWindow = globalThis.window;
const mounted = [];
try {
    // The share bar and the analysis ask the window for a timer, its origin and a resize; no picture is drawn here.
    globalThis.window = {
        addEventListener() {}, removeEventListener() {}, clearTimeout() {}, setTimeout: () => 0, devicePixelRatio: 1, location: { origin: 'https://padok.bg' },
    };
    /** An SFC as a module in the temp dir: `vue`, `@/game/…`, the share bar and the lazy analysis point at files. */
    const compile = async (name, folder = COMPONENTS) => {
        const filename = `${name}.vue`;
        const { descriptor, errors } = parse(sourceOf(`${folder}/${filename}`), { filename });
        assert.deepEqual(errors, [], `${filename} parses`);
        const code = compileScript(descriptor, { id: name, inlineTemplate: true }).content
            .replace(/from ['"]vue['"]/g, `from '${vueUrl}'`)
            .replace(/from ['"]@\/game\/([\w.-]+\.js)['"]/g, (_, file) => `from '${gameModule(file)}'`)
            .replace(/from ['"]@\/Components\/Game\/GameShareBar\.vue['"]/g, "from './GameShareBar.mjs'")
            .replace(/import\(['"]@\/Pages\/Game\/LapAnalysis\.vue['"]\)/g, "import('./LapAnalysis.mjs')");
        assert.doesNotMatch(code, /from ['"]@\//, `${filename}: no other alias import to resolve`);
        writeFileSync(join(dir, `${name}.mjs`), code);
        return (await import(pathToFileURL(join(dir, `${name}.mjs`)).href)).default;
    };
    await compile('LapAnalysis', 'resources/js/Pages/Game');
    await compile('GameShareBar');
    const Dialog = await compile('GameResultDialog');
    const Podium = await compile('GamePodiumDialog');
    const GamePredictionLine = await compile('GamePredictionLine');

    const calls = [];
    const call = (name) => (...args) => {
        calls.push([name, ...args]);
    };
    const PLAYER = { id: 7, name: 'Играч' };
    const PLAYER_CTA = { raceNameBg: 'Гран при на Саудитска Арабия', lockAtUtc: '2027-04-17T16:55:00+00:00', guest: false, url: '/races/5' };
    const GUEST_CTA = { ...PLAYER_CTA, guest: true, url: '/register' };
    // A lap whose chart ends hundredths off the two lap times' difference.
    const ANALYSIS = { length: 5788, speed: [280, 300, 310], brake: [0, 1, 0], throttle: [1, 0, 1], ghostSpeed: [279, 301, 309], delta: [0, -0.1, -0.19], sectors: [1 / 3, 2 / 3] };

    /**
     * The page's provide with a result up. `user` null is a guest, whose valid
     * lap leads with signing up.
     */
    const pageOf = ({ user = PLAYER, valid = true, mobile = false, turned = false, analysis = true, cta = null, hotlap = false, on = false } = {}) => ({
        activeDialog: ref('result'),
        analysis: shallowRef(analysis ? ANALYSIS : null),
        answerThrottleQuestion: call('answerThrottleQuestion'),
        authUser: ref(user),
        bests: ref({ lap_ms: 81046, sectors_ms: [26000, 27000, 28046] }),
        copiedChallenge: ref(null),
        copyChallenge: call('copyChallenge'),
        displayedLapMs: ref(null),
        duelFromBoard: call('duelFromBoard'),
        duelLinkManual: ref(null),
        focusDialog: call('focusDialog'),
        forcedLandscape: ref(turned),
        formatMs: (ms) => formatLapTime(ms / 1000),
        formatSectorMs: (ms) => (ms / 1000).toFixed(3),
        GameIcon: { name: 'GameIcon', props: ['name'], render() { return h('svg', { icon: this.name }); } },
        GamePredictionLine,
        guestPreview: ref(user === null && valid ? { rank: 2, ranked_users: 9, gap_ms: 812, purple_lap: false } : null),
        guestSaveKept: ref(81858),
        hotlapAvailable: ref(hotlap),
        invalidReason: ref('Срязан завой.'),
        isFirstPlace: ref(false),
        isMobile: ref(mobile),
        lapState: ref('green'),
        lapTextClass: ref('text-emerald-400'),
        leaderboard: ref([{ user_id: 3, name: 'Първи', lap_ms: 81046, has_ghost: true, is_you: false }, { user_id: 7, name: 'Играч', lap_ms: 81858, has_ghost: true, is_you: true }]),
        newLap: call('newLap'),
        OFFICIAL_GHOST_NAME,
        officialTargetHere: ref(null),
        onShared: call('onShared'),
        openGameFeedback: call('openGameFeedback'),
        predictionCta: ref(cta),
        quit: call('quit'),
        replaying: ref(false),
        result: ref({ valid, lapMs: 81858, sectorsMs: [26100, 27200, 28558] }),
        resultBoardOthers: ref(9),
        resultCta: shallowRef(null),
        resultDeltaPb: ref(`${MINUS}0,214`),
        resultDeltaRecord: ref('+0,812'),
        resultDialog: shallowRef(null),
        resultFirstOnThinBoard: ref(false),
        resultGuestLead: ref(user === null && valid),
        resultMeta: ref(user !== null && valid ? { rank: 4, personal_best: true, purple_lap: false } : null),
        resultRank: ref(user !== null && valid ? 4 : null),
        resultSectorStates: ref(['green', 'yellow', 'none']),
        resultShareLead: ref(user !== null && valid),
        resultTab: ref('times'),
        resultTarget: ref(null),
        resultTargetLine: ref(null),
        resultThinBoard: ref(false),
        resultThinFirst: ref('first'),
        resultTierBeforeMs: ref(null),
        sectorCellClass: () => 'border-zinc-700 bg-zinc-800/40',
        sectorTextClass: () => 'text-zinc-100',
        selectedTrack: ref({ slug: 'monza', name: 'Autodromo Nazionale Monza' }),
        setHotlap: call('setHotlap'),
        settings: ref({ hotlap: on }),
        shareRivalId: ref(null),
        signedOut: ref(false),
        startReplay: async () => {},
        submitError: ref(null),
        submitting: ref(false),
        throttleQuestion: ref(null),
        throttleQuestionShown: call('throttleQuestionShown'),
        trackNameBg: () => 'Монца',
        trackOutline: ref(null),
        unofficialLine: ref('1:21.858 (неофициално)'),
    });

    /** A dialog mounted on plain objects: its panel, body and footer, each element with its props, listeners included. */
    const mount = (page, component = Dialog) => {
        const drawing = new Proxy({}, { get: () => () => {}, set: () => true });
        const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null, ...(type === 'canvas' ? { getContext: () => drawing } : {}) });
        const insert = (child, parent, anchor = null) => {
            child.parent = parent;
            const at = anchor === null ? -1 : parent.children.indexOf(anchor);
            parent.children.splice(at === -1 ? parent.children.length : at, 0, child);
        };
        const body = node('body');
        const renderer = createRenderer({
            createElement: (type) => node(type),
            createText: (text) => node('#text', text),
            createComment: (text) => node('#comment', text),
            setText: (target, text) => {
                target.text = text;
            },
            setElementText: (target, text) => {
                target.children = [node('#text', text)];
            },
            insert,
            remove: (child) => {
                const siblings = child.parent?.children ?? [];
                siblings.splice(siblings.indexOf(child), 1);
                child.parent = null;
            },
            patchProp: (target, key, previous, next) => {
                target.props[key] = next;
            },
            parentNode: (target) => target.parent,
            nextSibling: (target) => {
                const siblings = target.parent?.children ?? [];
                return siblings[siblings.indexOf(target) + 1] ?? null;
            },
            // <Teleport to="body">.
            querySelector: () => body,
            insertStaticContent: (content, parent, anchor) => {
                const inserted = node('#static', content);
                insert(inserted, parent, anchor);
                return [inserted, inserted];
            },
        });
        calls.length = 0;
        const warnings = [];
        const app = renderer.createApp({ render: () => h(component) });
        app.config.warnHandler = (message) => warnings.push(message);
        app.config.globalProperties.route = (name, query = {}) => `/${name}${query.src ? `?src=${query.src}` : ''}`;
        app.provide('padok-game-page', page);
        app.mount(node('#root'));
        mounted.push(app);
        assert.deepEqual(warnings, [], 'mounts without a Vue warning');
        const panel = findAll(body, (element) => element.props.role === 'dialog')[0];
        const [scroll, footer] = elementsOf(panel);
        assert.match(classOf(scroll), /\boverflow-y-auto\b/, 'the body is the one scroll');
        assert.match(classOf(footer), /\bshrink-0\b/, 'the actions are pinned under it');
        return { panel, scroll, footer };
    };
    const classOf = (element) => element.props.class ?? '';
    const elementsOf = (element) => element.children.filter((child) => !child.type.startsWith('#'));
    const findAll = (element, wanted) => element.children
        .flatMap((child) => [...(!child.type.startsWith('#') && wanted(child) ? [child] : []), ...findAll(child, wanted)]);
    const textOf = (element) => (element.type.startsWith('#') ? (element.type === '#comment' ? '' : element.text) : element.children.map(textOf).join('')).replace(/\s+/g, ' ');
    const linesIn = (element) => findAll(element, (child) => child.type === 'a' && /прогноз/i.test(textOf(child)));
    const feedbackIn = (element) => findAll(element, (child) => child.type === 'button' && textOf(child).trim() === 'Мнение за играта');
    const switchesIn = (element) => findAll(element, (child) => child.type === 'label' && textOf(child).includes(HOTLAP_TITLE));
    const buttonsIn = (element) => findAll(element, (child) => child.type === 'button');
    const linksAndButtonsIn = (element) => findAll(element, (child) => child.type === 'button' || child.type === 'a');
    const barsIn = (element) => findAll(element, (child) => /\bshare-bar\b/.test(classOf(child)));
    /** The same elements in the same order. Never assert.equal() on an element: a failure would print every parent and listener that hangs on it. */
    const same = (elements, others) => elements.length === others.length && elements.every((element, i) => element === others[i]);
    /** What a screen reader calls a control. */
    const nameOf = (element) => (element.props['aria-label'] ?? textOf(element)).trim();
    const isRed = (element) => classOf(element).split(' ').includes('bg-[#e10600]');

    /**
     * The footer's labels in px: Inter 600 at 14 px, the red buttons' in
     * capitals with their tracking, measured in the page's font files (the host
     * here has no font). A new label needs its width here. The guest's red
     * button counts as its basis (basis-44): its text may take two lines.
     */
    const LABELS = {
        'НОВА ОБИКОЛКА': 134.3, '↻ ОПИТАЙ ПАК': 114.3, 'Нова обиколка': 104.6, 'НОВО СЪСТЕЗАНИЕ': 153.7, 'Ново състезание': 120.2,
        'Повторение': 84.6, 'Смени пистата': 105.5,
    };
    /** `px-2.5` → 10: a spacing utility's px, 0 without one. */
    const spacingOf = (own, name) => Number(own.find((token) => token.startsWith(`${name}-`) && /^[\d.]+$/.test(token.slice(name.length + 1)))?.slice(name.length + 1) ?? 0) * 4;
    const widthOf = (element) => {
        const own = classOf(element).split(' ');
        if (spacingOf(own, 'basis') > 0) {
            return spacingOf(own, 'basis');
        }
        assert.ok(own.includes('whitespace-nowrap'), `${nameOf(element)}: its label never breaks`);
        const text = textOf(element).trim();
        const label = own.includes('uppercase') ? text.toUpperCase() : text;
        assert.ok(label === '' || LABELS[label] !== undefined, `the width of „${label}“ is not known`);
        const icon = elementsOf(element).some((child) => child.type === 'svg') ? 20 : 0;
        const inner = (LABELS[label] ?? 0) + icon + (icon > 0 && label !== '' ? spacingOf(own, 'gap') : 0);
        return Math.max(spacingOf(own, 'min-w'), inner + 2 * spacingOf(own, 'px') + (own.includes('border') ? 2 : 0));
    };
    /**
     * The pinned footer as the flex row that wraps: how many rows, and its
     * height in px with its border and padding. `layer` is the dialog layer's
     * width, `safe` a notch's inset on either side, `sm` Tailwind's ≥ 640 px
     * (the viewport's width: a stage turned in a portrait viewport has none).
     */
    const footerBox = (footer, { layer, safe = 0, sm = true, analysis = true }) => {
        const own = classOf(footer).split(' ');
        for (const token of ['flex', 'flex-wrap', 'border-t']) {
            assert.ok(own.includes(token), `the footer is ${token}`);
        }
        const padding = (sm ? spacingOf(own, 'sm:p') : 0) || spacingOf(own, 'p');
        const inside = Math.min(analysis ? 672 : 448, layer - 2 * Math.max(8, safe)) - 2 - 2 * padding;
        const gap = spacingOf(own, 'gap');
        let rows = 0;
        let used = Infinity;
        for (const element of elementsOf(footer)) {
            const full = classOf(element).split(' ').includes('basis-full');
            for (const control of full ? elementsOf(element) : [element]) {
                assert.match(classOf(control), /\bmin-h-11\b/, `${nameOf(control)}: 44 px`);
            }
            const width = full ? inside : widthOf(element);
            if (used + gap + width > inside) {
                rows++;
                used = width;
            } else {
                used += gap + width;
            }
        }
        return { rows, height: 1 + 2 * padding + rows * 44 + (rows - 1) * gap };
    };
    /** Phones held sideways, then the stage turned in a portrait Safari (the layer is as wide as the viewport is high). */
    const PHONES = [
        ['844 × 390, a notch', { layer: 844, safe: 47 }], ['844 × 390', { layer: 844 }], ['667 × 375', { layer: 667 }], ['640 × 360', { layer: 640 }],
        ['568 × 320', { layer: 568, sm: false }], ['an iPhone 14, turned', { layer: 664, sm: false }], ['an iPhone SE, turned', { layer: 553, sm: false }],
    ];

    /** The page's own code, cut from Index.vue: top-level `const name = …` statements (page-rebuild-selftest's rule), run with `scope`. */
    const pageCode = (names, scope) => {
        const statement = (name) => {
            const start = pageSource.indexOf(`\nconst ${name} = `);
            assert.ok(start >= 0, `Index.vue declares ${name}`);
            const lines = pageSource.slice(start + 1).split('\n');
            const last = lines.findIndex(/[{([]$/.test(lines[0]) ? (line) => /^[\])}].*;$/.test(line) : (line) => /;(?:\s*\/\/.*)?$/.test(line));
            assert.ok(last >= 0, `${name} ends`);
            return lines.slice(0, last + 1).join('\n');
        };
        const given = { bgGap, bgSeconds, computed, formatDelta, formatLapTime, OFFICIAL_GHOST_NAME, targetLabel, ...scope };
        return new Function(...Object.keys(given), `${names.map(statement).join('\n')}\nreturn { ${names.join(', ')} };`)(...Object.values(given));
    };
    /** The page's result lines for a lap of `lapMs` against `target`, with the server's `pb` and `record`. */
    const linesOf = ({ lapMs = 80832, target = null, pb = null, record = null, valid = true, user = PLAYER } = {}) => {
        const { formatMs, ...lines } = pageCode(['formatMs', 'resultTargetLine', 'resultDeltaPb', 'resultDeltaRecord', 'resultShareLead', 'resultGuestLead'], {
            result: ref({ valid, lapMs }), resultTarget: ref(target), resultReference: ref({ pb, record }), authUser: ref(user),
        });
        assert.equal(formatMs(lapMs), formatLapTime(lapMs / 1000));
        return Object.fromEntries(Object.entries(lines).map(([name, line]) => [name, line.value]));
    };
    const OFFICIAL = { kind: 'official', name: OFFICIAL_GHOST_NAME, lapMs: 81046, sectorsMs: null };
    const PERSONAL = { kind: 'personal', name: null, lapMs: 81046, sectorsMs: null };
    const RIVAL = { kind: 'rival', name: 'Иван П.', lapMs: 81046, sectorsMs: null };

    await check('the stand-in provides every name the dialog takes, and so does the page (the W5 names once they are wired)', () => {
        const provided = Object.keys(pageOf());
        assert.deepEqual(takenNames.filter((name) => !provided.includes(name)), [], 'the stand-in');
        assert.deepEqual(NEW_NAMES.filter((name) => !takenNames.includes(name)), [], 'the dialog takes the W5 names');

        const start = pageSource.indexOf("provide('padok-game-page', {");
        const block = withoutComments(pageSource.slice(start, pageSource.indexOf('\n});', start)));
        const given = block.slice(block.indexOf('{') + 1).split(',').map((entry) => entry.split(':')[0].trim()).filter(Boolean);
        const missing = takenNames.filter((name) => !given.includes(name));
        if (missing.length === NEW_NAMES.length && NEW_NAMES.every((name) => missing.includes(name))) {
            console.log(`  (Index.vue does not provide ${missing.join(', ')} yet: the page's wiring comes with PAGE)`);
            return;
        }
        assert.deepEqual(missing, [], 'Index.vue provides them all');
    });

    await check('a page without the W5 names: the dialog as before, no new part and no warning', () => {
        for (const state of [{}, { user: null }, { user: null, mobile: true }, { valid: false }, { mobile: true, turned: true }]) {
            const page = pageOf({ ...state, cta: PLAYER_CTA, hotlap: true });
            for (const name of NEW_NAMES) {
                delete page[name];
            }
            const { panel } = mount(page);
            assert.equal(linesIn(panel).length, 0);
            assert.equal(switchesIn(panel).length, 0);
            assert.equal(feedbackIn(panel).length, state.user === null ? 0 : 1);
        }
    });

    await check('W5.11: on a desktop a player\'s line stands beside „Мнение за играта“ in the footer\'s last row', () => {
        for (const valid of [true, false]) {
            const { panel, footer } = mount(pageOf({ valid, cta: PLAYER_CTA }));
            const [line, feedback, ...rest] = elementsOf(elementsOf(footer).at(-1));
            assert.ok(same(linesIn(panel), [line]), 'one line in the dialog, in that row');
            assert.equal(line.props.href, '/races/5');
            assert.equal(textOf(line), 'Не си прогнозирал: Гран при на Саудитска Арабия · Заключва се 17.04, 19:55→');
            assert.ok(same(feedbackIn(footer), [feedback]));
            assert.equal(rest.length, 0);
            feedback.props.onClick();
            assert.deepEqual(calls.at(-1), ['openGameFeedback']);
            // The line takes the room that is left, never more.
            assert.match(classOf(line), /\bw-px grow\b/);
        }
    });

    await check('W5.11: on a desktop a guest\'s line is the footer\'s last row', () => {
        for (const valid of [true, false]) {
            const { panel, footer } = mount(pageOf({ user: null, valid, cta: GUEST_CTA }));
            const row = elementsOf(elementsOf(footer).at(-1));
            assert.ok(row.length === 1 && same(linesIn(panel), row), 'the one line, alone in the row');
            assert.equal(row[0].props.href, '/register');
            assert.equal(textOf(row[0]), 'Лигата на прогнозите · Регистрирай се и прогнозирай→');
        }
    });

    await check('W5.11: on a phone the line ends the body, and the pinned actions do not know of it', () => {
        /** An element as plain data: its type, classes, label and children. */
        const plain = (element) => [element.type, classOf(element), element.props['aria-label'], textOf(element), elementsOf(element).map(plain)];
        for (const [user, cta] of [[PLAYER, PLAYER_CTA], [null, GUEST_CTA]]) {
            for (const turned of [false, true]) {
                for (const valid of [true, false]) {
                    const state = { user, valid, mobile: true, turned };
                    const { panel, scroll, footer } = mount(pageOf({ ...state, cta }));
                    const [line, source] = elementsOf(scroll).slice(-2);
                    assert.ok(same(linesIn(panel), [line]), 'one line in the dialog');
                    assert.equal(line.props.href, cta.url);
                    assert.match(textOf(source), /OpenStreetMap/, 'only the source line follows it');
                    assert.deepEqual(plain(footer), plain(mount(pageOf({ ...state, cta: null })).footer), 'nothing new under the thumbs');
                }
            }
        }
    });

    await check('W5.11: no line without an open round', () => {
        for (const user of [PLAYER, null]) {
            for (const mobile of [false, true]) {
                const { panel, footer } = mount(pageOf({ user, mobile, cta: null }));
                const second = user === null || mobile ? 0 : 1;
                assert.equal(linesIn(panel).length, 0);
                assert.equal(elementsOf(footer).filter((element) => classOf(element).includes('basis-full')).length, second, 'no empty row');
                assert.equal(feedbackIn(footer).length, second);
            }
        }
    });

    await check('W6.10: a phone\'s pinned actions are one row of 44 px, a player\'s and a guest\'s, and never scroll on their own', () => {
        for (const [phone, view] of PHONES) {
            for (const [user, cta] of [[PLAYER, PLAYER_CTA], [null, GUEST_CTA]]) {
                for (const valid of [true, false]) {
                    const label = `${phone}, ${user === null ? 'a guest' : 'a player'}, valid ${valid}`;
                    const { scroll, footer } = mount(pageOf({ user, valid, mobile: true, turned: view.sm === false, cta }));
                    const { rows, height } = footerBox(footer, view);
                    assert.equal(rows, 1, label);
                    assert.equal(height, view.sm === false ? 69 : 77, label);
                    assert.deepEqual(elementsOf(footer).map(nameOf), [
                        ...(user === null && valid ? ['Регистрирай се и запази времето'] : []), valid ? 'Нова обиколка' : '↻ Опитай пак', 'Повторение', 'Смени пистата',
                    ], label);
                    assert.equal(feedbackIn(scroll).length, user === null ? 0 : 1, 'a player\'s „Мнение за играта“ is in the body');
                    for (const element of [footer, ...findAll(footer, () => true)]) {
                        assert.doesNotMatch(classOf(element), /\boverflow-/, `${label}: no scroll of its own`);
                    }
                }
            }
        }
        // The guest's red button in two lines of text-sm at leading-tight (35 px) stays within the 44 px with its padding.
        const [register] = elementsOf(mount(pageOf({ user: null, mobile: true })).footer);
        assert.equal(register.props.href, '/register?src=game');
        const own = classOf(register).split(' ');
        assert.ok(['min-h-11', 'text-sm', 'leading-tight'].every((token) => own.includes(token)), classOf(register));
        assert.ok(2 * 17.5 + 2 * spacingOf(own, 'py') <= 44, classOf(register));
    });

    await check('W6.10: a desktop\'s actions are one row too, the prediction line and „Мнение за играта“ under it', () => {
        for (const [user, cta] of [[PLAYER, PLAYER_CTA], [null, GUEST_CTA]]) {
            for (const valid of [true, false]) {
                assert.equal(footerBox(mount(pageOf({ user, valid, cta: null })).footer, { layer: 1366 }).rows, user === null ? 1 : 2);
                assert.equal(footerBox(mount(pageOf({ user, valid, cta })).footer, { layer: 1366 }).rows, 2);
            }
        }
        const says = (state) => textOf(mount(pageOf(state)).footer).includes('Повторение');
        assert.ok(says({}), 'the replay\'s word where the row has the room');
        assert.ok(!says({ user: null }) && !says({ mobile: true }) && !says({ analysis: false }), 'else the icon alone, which keeps its label');
        // Without an analysis the panel is narrow (max-w-md); a player's buttons still stand side by side.
        assert.equal(footerBox(mount(pageOf({ analysis: false, mobile: true })).footer, { layer: 844, analysis: false }).rows, 1);
    });

    await check('W6.10: the share bar is the one share entry; a player\'s begins with „Предизвикай приятел“; one red button', () => {
        for (const mobile of [false, true]) {
            for (const [state, first] of [[{}, '⚔️ Предизвикай приятел'], [{ user: null }, 'Сподели'], [{ valid: false }, 'Сподели'], [{ user: null, valid: false }, 'Сподели']]) {
                const { panel, scroll } = mount(pageOf({ ...state, mobile }));
                const [bar] = barsIn(scroll);
                assert.ok(bar !== undefined && same(barsIn(panel), [bar]), 'one bar, in the body');
                const inBar = buttonsIn(bar);
                assert.equal(nameOf(inBar[0]), first, JSON.stringify(state));
                assert.equal(nameOf(inBar[1]), '🔗 Копирай линка');
                assert.equal(inBar.length, state.valid === false ? 2 : 4, 'no picture of an invalid lap');
                const elsewhere = linksAndButtonsIn(panel).filter((element) => !inBar.includes(element));
                assert.ok(elsewhere.length >= 3);
                for (const element of elsewhere) {
                    assert.doesNotMatch(`${nameOf(element)} ${element.props.title ?? ''}`, /сподели|предизвикай/i, nameOf(element));
                    assert.equal(findAll(element, (child) => child.props.icon === 'share').length, 0, nameOf(element));
                }
                const red = linksAndButtonsIn(panel).filter(isRed).map(nameOf);
                assert.equal(red.length, 1, red.join(', '));
            }
        }
    });

    /** The analysis tab's figures, label to value, once its chunk is here. */
    const analysed = async (page) => {
        page.resultTab.value = 'analysis';
        const { panel } = mount(page);
        const deadline = Date.now() + 10_000;
        while (findAll(panel, (element) => element.type === 'dl').length === 0 && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return Object.fromEntries(findAll(panel, (element) => element.type === 'dt')
            .map((term) => [textOf(term).trim(), textOf(elementsOf(term.parent).find((child) => child.type === 'dd')).trim()]));
    };

    await check('W6.10: the analysis measures against the Times tab\'s ghost: one difference in both, to the thousandth', async () => {
        for (const [target, label, name] of [[OFFICIAL, 'Цел', 'Чичо Падок'], [RIVAL, 'Иван П.', 'Иван П.'], [PERSONAL, 'Личен дух', 'личния дух']]) {
            // The server's best is another lap, a faster one from another device.
            const { resultTargetLine } = linesOf({ target, pb: 80500 });
            assert.deepEqual(resultTargetLine, { label, time: '1:21.046', delta: `${MINUS}0,214` });
            const page = { ...pageOf(), result: ref({ valid: true, lapMs: 80832, sectorsMs: [26100, 26200, 28532] }), resultTarget: ref(target), resultTargetLine: ref(resultTargetLine) };
            assert.match(textOf(mount(page).scroll), new RegExp(`${label.replace('.', '\\.')} 1:21\\.046 ?${MINUS}0,214`));
            const metrics = await analysed(page);
            assert.equal(metrics[`Срещу ${name}`], `${MINUS}0,214 с`, `not the chart's last bin: ${JSON.stringify(metrics)}`);
        }
    });

    await check('the page\'s target line: the server\'s best is „спрямо личния“, any other ghost is named; none for an invalid lap', () => {
        const same = linesOf({ target: PERSONAL, pb: 81046, record: 80832 });
        assert.equal(same.resultTargetLine, null, 'the ghost is that best: said once');
        assert.equal(same.resultDeltaPb, `${MINUS}0,214`);
        assert.equal(same.resultDeltaRecord, '±0,000', 'a draw with the record');
        assert.equal(linesOf({ target: PERSONAL }).resultTargetLine.label, 'Личен дух', 'a guest, or a player without a saved lap');
        assert.equal(linesOf({ target: PERSONAL }).resultDeltaPb, null);
        assert.equal(linesOf({ target: OFFICIAL, pb: 81046 }).resultTargetLine.label, 'Цел', 'his number is „Цел“, whatever the best is');
        assert.equal(linesOf({ target: OFFICIAL, lapMs: 81046 }).resultTargetLine.delta, '±0,000');
        assert.equal(linesOf({ target: OFFICIAL, valid: false }).resultTargetLine, null);
        assert.equal(linesOf({ target: null }).resultTargetLine, null);
    });

    await check('who leads: a player\'s valid lap challenges, a guest\'s signs up, an invalid one does neither', () => {
        const leads = (state) => {
            const { resultShareLead, resultGuestLead } = linesOf(state);
            return [resultShareLead, resultGuestLead];
        };
        assert.deepEqual(leads({}), [true, false]);
        assert.deepEqual(leads({ pb: 80000, record: 79000 }), [true, false], 'a slower lap too: the link is a duel with the player\'s best');
        assert.deepEqual(leads({ user: null }), [false, true]);
        assert.deepEqual(leads({ valid: false }), [false, false]);
        assert.deepEqual(leads({ valid: false, user: null }), [false, false]);
    });

    await check('a difference\'s colour goes by its sign: ahead, behind, and neither for an even lap', () => {
        const colours = (delta) => {
            const page = { ...pageOf(), resultDeltaPb: ref(delta), resultDeltaRecord: ref(delta), resultTargetLine: ref({ label: 'Цел', time: '1:21.046', delta }) };
            return findAll(mount(page).scroll, (element) => element.type === 'span' && textOf(element) === delta).map((element) => /text-([a-z]+)-\d+/.exec(classOf(element))[1]);
        };
        assert.deepEqual(colours(`${MINUS}0,214`), ['emerald', 'fuchsia', 'emerald']);
        assert.deepEqual(colours('+0,214'), ['red', 'red', 'red']);
        assert.deepEqual(colours('±0,000'), ['zinc', 'zinc', 'zinc'], 'a draw with the record is no purple');
    });

    await check('W6.9: a guest\'s place is an ordinal, his gap has its unit; a player\'s place „№“', () => {
        const guest = textOf(mount(pageOf({ user: null })).scroll);
        assert.ok(guest.includes('Това е 2-ро време от 10 в Падок') || /Това е ?2-ро ?време от 10 в Падок/.test(guest), guest);
        assert.ok(guest.includes('На 0,812 с от най-бързия'), guest);
        assert.ok(textOf(mount(pageOf()).scroll).includes('Позиция №4'));
    });

    await check('W6.11: the tabs control one panel, named by the open one; that one alone is a stop of the Tab key', async () => {
        const page = pageOf();
        const { scroll } = mount(page);
        const [list] = findAll(scroll, (element) => element.props.role === 'tablist');
        assert.equal(list.props['aria-label'], 'Изглед на резултата');
        const tabs = findAll(list, (element) => element.props.role === 'tab');
        assert.deepEqual(tabs.map(nameOf), ['Времена', 'Анализ']);
        const [panel, ...more] = findAll(scroll, (element) => element.props.role === 'tabpanel');
        assert.equal(more.length, 0);
        const expectOpen = (open) => {
            assert.deepEqual(tabs.map((tab) => tab.props['aria-selected']), [String(open === 0), String(open === 1)]);
            assert.deepEqual(tabs.map((tab) => tab.props.tabindex), [open === 0 ? 0 : -1, open === 1 ? 0 : -1]);
            assert.equal(panel.props['aria-labelledby'], tabs[open].props.id);
        };
        assert.ok(panel.props.id && tabs.every((tab) => tab.props['aria-controls'] === panel.props.id));
        assert.equal(panel.props.tabindex, 0, 'its first lines are no controls');
        assert.ok(textOf(panel).includes('1:21.858') && textOf(panel).includes('Сектор 1'), 'the times are in it');
        assert.equal(barsIn(panel).length, 0, 'the share bar belongs to both tabs');
        expectOpen(0);

        /** A key on a tab, as the browser hands it over: true when the page kept it from the browser. */
        let focused = null;
        const press = async (at, key) => {
            let kept = false;
            const element = (index) => (tabs[index] === undefined ? null : {
                get nextElementSibling() { return element(index + 1); },
                get previousElementSibling() { return element(index - 1); },
                click: () => tabs[index].props.onClick(),
                focus: () => {
                    focused = index;
                },
            });
            for (const listener of [tabs[at].props.onKeydown].flat()) {
                listener({ key, currentTarget: element(at), preventDefault: () => {
                    kept = true;
                } });
            }
            await nextTick();
            return kept;
        };
        for (const [from, key, to] of [[0, 'ArrowRight', 1], [1, 'ArrowRight', 0], [0, 'ArrowLeft', 1], [1, 'ArrowLeft', 0]]) {
            assert.equal(await press(from, key), true, `${key} does not scroll the dialog`);
            assert.equal(page.resultTab.value, ['times', 'analysis'][to], `${key} from ${from}`);
            assert.equal(focused, to, 'the focus goes with it');
            expectOpen(to);
        }
        for (const key of ['Tab', 'Enter', 'ArrowDown']) {
            assert.equal(await press(0, key), false, `${key} stays the browser's`);
        }
        assert.equal(page.resultTab.value, 'times');

        const plain = mount(pageOf({ analysis: false })).scroll;
        assert.equal(findAll(plain, (element) => ['tablist', 'tab', 'tabpanel'].includes(element.props.role) || element.props['aria-labelledby']?.startsWith('result-tab')).length, 0,
            'no analysis: no tabs and no panel of theirs');
    });

    await check('W6.11: the dialog\'s Tab ring leaves out what the browser does not stop at (the tab that is not open)', () => {
        const element = (tabIndex, extra = {}) => ({ tabIndex, getClientRects: () => [{}], getAttribute: () => null, ...extra });
        const [closed, open, hidden, silent] = [
            element(-1), element(0), element(0, { getClientRects: () => [] }), element(0, { getAttribute: (name) => (name === 'aria-hidden' ? 'true' : null) }),
        ];
        const { focusableIn } = pageCode(['focusableIn'], {});
        assert.deepEqual(focusableIn({ querySelectorAll: () => [closed, open, hidden, silent] }), [open]);
        assert.deepEqual(focusableIn(null), []);
    });

    await check('W5.12: the hotlap switch only where the page offers it; a tick goes through setHotlap', () => {
        assert.equal(switchesIn(mount(pageOf({ hotlap: false })).panel).length, 0);
        assert.equal(switchesIn(mount(pageOf({ user: null, hotlap: false })).panel).length, 0, 'a guest\'s laps keep the full result');

        for (const on of [false, true]) {
            const { scroll, footer } = mount(pageOf({ hotlap: true, on }));
            assert.equal(switchesIn(footer).length, 0);
            const [label] = switchesIn(scroll);
            assert.equal(textOf(label).trim(), `${HOTLAP_TITLE}${HOTLAP_HINT}`);
            const [box] = findAll(label, (element) => element.type === 'input');
            assert.equal(box.props.type, 'checkbox');
            assert.equal(box.props.checked, on, 'the saved setting');
            box.props.onChange({ target: { checked: !on } });
            assert.deepEqual(calls.at(-1), ['setHotlap', !on]);
        }
    });

    await check('W5.12: the pause sheet\'s switch says the same (a hotlap opens no result, so the way back is there)', () => {
        const sheet = withoutComments(sourceOf(`${COMPONENTS}/GamePauseSheet.vue`));
        if (!sheet.includes('setHotlap')) {
            console.log('  (GamePauseSheet.vue has no hotlap switch yet: it comes with PAGE)');
            return;
        }
        for (const text of [HOTLAP_TITLE, HOTLAP_HINT]) {
            assert.ok(sheet.includes(text), text);
        }
    });

    await check('the first focus stays on the next lap, on the same button when the server\'s answer comes; no new part takes it', async () => {
        const page = { ...pageOf({ cta: PLAYER_CTA, hotlap: true }), resultMeta: ref(null) };
        const { footer } = mount(page);
        assert.deepEqual(calls.filter(([name]) => name === 'focusDialog'), [['focusDialog', 'result']]);
        const [again] = buttonsIn(footer).filter((element) => nameOf(element) === 'Нова обиколка');
        assert.ok(page.resultCta.value === again);
        page.resultMeta.value = { rank: 1, personal_best: true, purple_lap: true };
        await nextTick();
        assert.ok(page.resultCta.value === again && buttonsIn(footer).includes(again));
        again.props.onClick();
        assert.deepEqual(calls.at(-1), ['newLap']);
        const guest = pageOf({ user: null });
        mount(guest);
        assert.equal(nameOf(guest.resultCta.value), 'Нова обиколка', 'a guest\'s too: Enter means „again“');
        assert.doesNotMatch(withoutComments(dialogSource), /\bautofocus\b/i);
    });

    await check('a guest reads which time waits for him: this one, his faster one, or none; the red button promises no more', () => {
        const shown = (kept) => {
            const { scroll, footer } = mount({ ...pageOf({ user: null }), guestSaveKept: ref(kept) });
            return { text: textOf(scroll), button: nameOf(elementsOf(footer)[0]) };
        };
        const promise = 'Регистрирай се и те връщаме тук — времето влиза в класацията само. Пазим го 24 часа.';
        const faster = 'Тук пазим по-бързото ти време на тази писта: 1:20.000. Регистрирай се и то влиза в класацията само.';
        const none = 'Влез, за да записваш времената си в класацията.';
        for (const [kept, says, button] of [[81858, promise, 'Регистрирай се и запази времето'], [80000, faster, 'Регистрирай се и запази времето'], [null, none, 'Регистрирай се']]) {
            const { text, button: lead } = shown(kept);
            assert.deepEqual([promise, faster, none].filter((line) => text.includes(line)), [says]);
            assert.equal(lead, button);
        }
    });

    await check('a player whose session has ended gets the way in beside the page\'s words; any other failure has none', () => {
        const words = 'Времето още не е записано, но го пазим тук.';
        for (const ended of [true, false]) {
            const { scroll } = mount({ ...pageOf(), submitError: ref(words), signedOut: ref(ended) });
            const [alert] = findAll(scroll, (element) => element.props.role === 'alert');
            assert.ok(textOf(alert).includes(words));
            assert.deepEqual(findAll(alert, (element) => element.type === 'a').map((link) => [nameOf(link), link.props.href]), ended ? [['Вход', '/game/save-lap']] : []);
        }
        assert.equal(findAll(mount({ ...pageOf(), signedOut: ref(true) }).scroll, (element) => element.props.href === '/game/save-lap').length, 0, 'nothing to say, no link');
    });

    await check('the cup and the № on the picture belong to a best lap: a slower lap of the leader has neither', () => {
        const of = (resultMeta) => Object.values(pageCode(['resultRank', 'isFirstPlace'], { resultMeta: ref(resultMeta) })).map((value) => value.value);
        assert.deepEqual(of({ rank: 1, personal_best: true }), [1, true]);
        assert.deepEqual(of({ rank: 1, personal_best: false }), [null, false]);
        assert.deepEqual(of({ rank: 2, personal_best: true }), [2, false]);
        assert.deepEqual(of(null), [null, false], 'before the server has answered');
        assert.match(dialogSource, /:rank="resultRank"/);
        assert.match(dialogSource, /v-if="isFirstPlace && !resultFirstOnThinBoard"/);
    });

    await check('the pre-start: once the track has loaded the focus goes from „Отказ“ to „Карай“, unless the player has moved it', async () => {
        const focusAfter = async ({ isLoading = false, dialog = 'prestart', at = 'cancel' } = {}) => {
            const document = { activeElement: null };
            const element = (name) => ({ name, focus() { document.activeElement = this; } });
            const [cancel, cta, sound] = ['cancel', 'cta', 'sound'].map(element);
            document.activeElement = { cancel, sound }[at];
            const { focusReadyStart } = pageCode(['focusDialog', 'focusReadyStart'], {
                activeDialog: ref(dialog), document, loading: ref(isLoading), nextTick, dialogElement: () => null, podiumCta: ref(null), resultCta: ref(null),
                preStartCancel: shallowRef(cancel), preStartCta: shallowRef(cta),
            });
            await focusReadyStart(isLoading);
            return document.activeElement.name;
        };
        assert.equal(await focusAfter(), 'cta');
        assert.equal(await focusAfter({ at: 'sound' }), 'sound', 'he is on another control');
        assert.equal(await focusAfter({ isLoading: true }), 'cancel', 'the next load begins');
        assert.equal(await focusAfter({ dialog: null }), 'cancel', 'the pre-start is closed');
        assert.match(pageSource, /\bwatch\(loading, focusReadyStart\);/);
    });

    await check('the line comes from the page: a lazy part must not import what the page chunk holds', () => {
        const script = withoutComments(dialogSource.match(/<script setup>([\s\S]*?)<\/script>/)[1]);
        assert.doesNotMatch(script, /from ['"]@\/Components\/Game\/GamePredictionLine\.vue['"]/);
        assert.doesNotMatch(script, /from ['"]@\/game\/lapTargets\.js['"]/);
    });

    // ── The race: what the page writes, and the podium ──────────────────────

    const CLASSIFICATION = [
        { position: 1, name: 'Колев', isPlayer: false, finished: true, totalMs: 330_000, gapMs: null, penalties: 0, bestLapMs: 81_000, fastestLap: true },
        { position: 2, name: 'Ти', isPlayer: true, finished: true, totalMs: 339_749, gapMs: 9749, penalties: 2, bestLapMs: 81_400, fastestLap: false },
        { position: 3, name: 'Петров', isPlayer: false, finished: false, lapsDown: 1, totalMs: null, gapMs: null, penalties: 0, bestLapMs: null, fastestLap: false },
    ];
    const WON = CLASSIFICATION.map((row) => ({ ...row, isPlayer: row.position === 1 }));
    const raceOf = (classification, laps = 3) => ({
        position: classification.find((row) => row.isPlayer).position, totalMs: 339_749, raceMs: 329_749, penalties: 2, trackLimits: 1, contactFaults: 1, level: 'novak', laps, final: true,
        standings: classification.map(({ name, isPlayer }) => ({ name, isPlayer })), rival: { name: 'Иван П.', deltaMs: -1234 }, classification,
    });
    const raceLines = (classification) => pageCode(['formatMs', 'classificationTime', 'podiumGapLine'], { raceResult: ref(raceOf(classification)) });
    /** The page's provide with a race's end up. */
    const podiumOf = (classification, user = PLAYER, laps = 3) => {
        const { classificationTime, podiumGapLine } = raceLines(classification);
        return {
            ...pageOf({ user }), activeDialog: ref('podium'), classificationTime, feedbackSaved: ref(false), guestSaveKept: ref(339_749), hasPlayed: ref(true), newRace: call('newRace'),
            podiumCta: shallowRef(null), podiumDialog: shallowRef(null), podiumGapLine, RACE_PENALTY_SECONDS: 5, raceBoardLabel: () => 'Новак, 3 обиколки',
            raceChoice: ref({ level: 'novak', laps }), raceGuestLead: ref(user === null), raceHasTrace: ref(true), raceMeta: ref(null), raceResult: ref(raceOf(classification, laps)),
            raceShareLead: ref(true), raceSubmitError: ref(null), raceSubmitting: ref(false), raceTotalLaps: ref(laps), RIVAL_COUNT: 5, shareRaceRivalId: ref(null),
        };
    };

    await check('W6.9: a race\'s gaps as the page writes them: the podium, the tower, lap 1', () => {
        const second = raceLines(CLASSIFICATION);
        assert.equal(second.podiumGapLine.value, `+9,7${NBSP}с до П1 · най-добра обиколка 1:21.400`);
        assert.deepEqual(CLASSIFICATION.map(second.classificationTime), ['5:30.000', '+9,749', '+1 обик.']);
        assert.equal(raceLines(WON).podiumGapLine.value, `9,7${NBSP}с пред П2 · най-добра обиколка 1:21.000`, 'an amount has no sign');

        const { towerGap } = pageCode(['signedGap', 'towerGap'], {});
        const rows = [{ lapped: 0, gapS: 0 }, { lapped: 0, gapS: 1.2 }, { lapped: 0, gapS: 0 }, { lapped: 0, gapS: -0.3 }, { lapped: 2, gapS: 3 }, { lapped: 0, gapS: null }];
        assert.deepEqual(rows.map(towerGap), ['Лидер', '+1,2', '0,0', '0,0', '+2 обик.', ''], 'behind is never a minus');

        const gaps = (tower, position) => pageCode(['signedGap', 'raceGaps'], { telemetry: ref({ tower, position }) }).raceGaps.value;
        const row = (gapS, extra = {}) => ({ lapped: 0, gapS, ...extra });
        assert.equal(gaps([row(0), row(0.4, { isPlayer: true }), row(0.8)], 2), `П1 +0,4 · П3 ${MINUS}0,8`);
        assert.equal(gaps([row(0), row(0, { isPlayer: true }), row(0)], 2), 'П1 0,0 · П3 0,0', 'side by side: no sign to decode');
        assert.equal(gaps([row(0), row(0.3, { isRival: true }), row(0.4, { isPlayer: true })], 2), 'П1 +0,7', 'across the rival\'s ghost');
    });

    await check('W6.9: the HUD names its ghost as it stands after „срещу“', () => {
        const tag = (dots, rival = null) => pageCode(['ghostTag'], { telemetry: ref({ mapDots: dots }), rivalInfo: ref(rival) }).ghostTag.value;
        assert.equal(tag([{ t: 0 }, { t: 2 }]), 'Чичо Падок');
        assert.equal(tag([{ t: 3 }]), 'личния дух');
        assert.equal(tag([{ t: 4 }], { name: 'Иван П.' }), 'Иван П.');
        assert.equal(tag([]), 'духа');
        assert.match(pageSource, /срещу \{\{ ghostTag \}\}/);
    });

    await check('W6.9: the podium: „с“ after the penalties and the rival\'s difference; the cup is silent; one red button', () => {
        const { panel, scroll, footer } = mount(podiumOf(CLASSIFICATION), Podium);
        const text = textOf(scroll);
        for (const part of ['5:29.749 + 2 × 5 с', `Срещу Иван П.: ${MINUS}1,234 с`, '+10 с', '+9,7 с до П1', '+9,749', 'Би го!']) {
            assert.ok(text.includes(part) || text.replaceAll(': ', ':').includes(part.replaceAll(': ', ':')), `${part}: ${text}`);
        }
        assert.doesNotMatch(text, /\d ?s\b|#\d/);
        const [bar] = barsIn(panel);
        assert.equal(nameOf(buttonsIn(bar)[0]), '⚔️ Предизвикай приятел');
        assert.ok(same(linksAndButtonsIn(panel).filter(isRed), linksAndButtonsIn(footer).slice(0, 1)), 'the footer\'s „Ново състезание“');

        // The result's one row, for a player on a phone and on a desktop; a guest's lead has a row of its own above the three.
        const feedback = 'Мнение за играта';
        for (const [user, mobile, layer, rows, names] of [
            [PLAYER, true, 844, 1, ['Ново състезание', 'Повторение', 'Смени пистата']], [PLAYER, true, 511, 1, ['Ново състезание', 'Повторение', 'Смени пистата']],
            [PLAYER, false, 1366, 2, ['Ново състезание', 'Повторение', 'Смени пистата', feedback]],
            [null, true, 511, 2, ['Регистрирай се и запази състезанието', 'Ново състезание', 'Повторение', 'Смени пистата']],
        ]) {
            const shown = mount({ ...podiumOf(CLASSIFICATION, user), isMobile: ref(mobile) }, Podium);
            const label = `${user === null ? 'a guest' : 'a player'}, ${layer} px`;
            assert.deepEqual(linksAndButtonsIn(shown.footer).map(nameOf), names, label);
            assert.equal(footerBox(shown.footer, { layer, analysis: false }).rows, rows, label);
            assert.equal(linksAndButtonsIn(shown.scroll).filter((element) => nameOf(element) === feedback).length, user !== null && mobile ? 1 : 0, `${label}: the feedback ends the body on a phone`);
        }

        // A sprint ends on the lap from the grid, which the game does not keep: nothing to show again, so no button that does nothing.
        const sprint = mount(podiumOf(CLASSIFICATION, PLAYER, 1), Podium);
        assert.deepEqual(linksAndButtonsIn(sprint.footer).map(nameOf).filter((name) => name !== feedback), ['Ново състезание', 'Смени пистата']);

        // What waits, and the way in, as on the result.
        const guest = (kept) => mount({ ...podiumOf(CLASSIFICATION, null), guestSaveKept: ref(kept) }, Podium);
        assert.ok(textOf(guest(339_749).scroll).includes('Регистрирай се и те връщаме тук — времето влиза в класацията само. Пазим го 24 часа.'));
        assert.ok(textOf(guest(330_000).scroll).includes('Тук пазим по-бързото ти състезание на тази писта: 5:30.000. Регистрирай се и то влиза в класацията само.'));
        assert.doesNotMatch(textOf(guest(null).scroll), /Пазим|Регистрирай се/);
        assert.equal(nameOf(linksAndButtonsIn(guest(null).footer)[0]), 'Регистрирай се', 'nothing is kept, so nothing is promised');
        const [alert] = findAll(mount({ ...podiumOf(CLASSIFICATION), raceSubmitError: ref('Вече не си вписан.'), signedOut: ref(true) }, Podium).scroll, (element) => element.props.role === 'alert');
        assert.deepEqual(findAll(alert, (element) => element.type === 'a').map((link) => link.props.href), ['/game/save-lap']);

        const [cup] = findAll(mount(podiumOf(WON), Podium).scroll, (element) => element.type === 'span' && textOf(element) === '🏆');
        assert.equal(cup.props['aria-hidden'], 'true');
        assert.match(textOf(cup.parent), /Победа!/);
    });
} finally {
    // Before the window goes: an analysis whose chunk lands later would still draw.
    mounted.forEach((app) => app.unmount());
    globalThis.window = previousWindow;
    rmSync(dir, { recursive: true, force: true });
}

console.log(`Result dialog: ${checks} checks passed.`);
