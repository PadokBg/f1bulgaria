/**
 * The game's Bulgarian numbers and words (step 7 W6.9):
 *
 * - bgFormat.js: the decimal comma, rounding in whole numbers, the signs, the
 *   Cyrillic „с“ on a no-break space, the ordinals' endings, the circuits'
 *   places; the same text on the server and in the browser, because it asks
 *   no Intl, and still the text Intl writes in Bulgarian;
 * - LapAnalysis.vue, compiled from its SFC and mounted on plain objects with
 *   a recording 2D context: it names the ghost it compares with, and its
 *   figure is the lap minus that ghost's lap, as on the Times tab;
 * - every text a player can read, in the page's components and the game's
 *   modules: no Latin „s“ after a number, no „#“ before one, no „Δ“, no
 *   decimal dot but a clock's, no decimals and no ordinals made by hand.
 *
 *   node scripts/game/bg-format-selftest.mjs
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { babelParse, compileScript, parse } from 'vue/compiler-sfc';
import { createRenderer, h, nextTick, shallowReactive } from 'vue';

import { bgGap, bgKilometres, bgOrdinal, bgPlace, bgSeconds, bgSignedSeconds } from '../../resources/js/game/bgFormat.js';
import { TRACK_NAMES_FILE, parseTrackNames, readCatalogue } from './build-share-image.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sourceOf = (path) => readFileSync(join(root, 'resources/js', path), 'utf8');
const withoutComments = (code) => code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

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

// ---------------------------------------------------------------------------
// bgFormat.js
// ---------------------------------------------------------------------------

await check('decimals: a comma, whole-number rounding with halves away from zero, zeros kept', () => {
    const table = [
        [412, 3, '0,412'], [5, 3, '0,005'], [1234.4, 3, '1,234'], [999.6, 3, '1,000'], [61204, 3, '61,204'],
        [210, 2, '0,21'], [215, 2, '0,22'], [1000, 2, '1,00'], [9, 2, '0,01'],
        [9749, 1, '9,7'], [150, 1, '0,2'], [250, 1, '0,3'], [350, 1, '0,4'], [49, 1, '0,0'], [12345, 1, '12,3'], [0, 1, '0,0'],
    ];
    for (const [ms, digits, expected] of table) {
        assert.equal(bgSeconds(ms, digits), `${expected}${NBSP}с`, `${ms} at ${digits}`);
        assert.equal(bgGap(ms, digits).slice(1), expected, `${ms} at ${digits}`);
    }
    // Against long division on whole numbers: no float ever decides a half.
    for (const digits of [1, 2, 3]) {
        const unit = [100, 10, 1][digits - 1];
        for (let ms = 0; ms <= 12_000; ms++) {
            const steps = (ms - (ms % unit)) / unit + ((ms % unit) * 2 >= unit ? 1 : 0);
            assert.equal(Number(bgGap(ms, digits).slice(1).replace(',', '')), steps, `${ms} at ${digits}`);
        }
    }
});

await check('a gap: + slower, U+2212 faster, ± for what rounds to nothing, never „−0,0“', () => {
    assert.equal(bgGap(842, 3), '+0,842');
    assert.equal(bgGap(-214, 3), `${MINUS}0,214`);
    assert.equal(bgGap(-214, 3).codePointAt(0), 0x2212, 'the minus of format.js');
    assert.equal(bgGap(-12345, 1), `${MINUS}12,3`);
    for (const ms of [0, -0, 49, -49, 0.4]) {
        assert.equal(bgGap(ms, 1), '±0,0', String(ms));
    }
    assert.equal(bgGap(-50, 1), `${MINUS}0,1`, 'the first that shows');
    assert.equal(bgGap(-0.4, 3), '±0,000');
    assert.equal(bgSignedSeconds(-400, 1), `${MINUS}0,4${NBSP}с`);
    assert.equal(bgSignedSeconds(1234, 3), `+1,234${NBSP}с`);
    assert.equal(bgSignedSeconds(0, 1), `±0,0${NBSP}с`);
});

await check('the unit is the Cyrillic „с“ on a no-break space', () => {
    for (const text of [bgSeconds(684, 3), bgSignedSeconds(-684, 3)]) {
        assert.deepEqual([...text].slice(-2).map((char) => char.codePointAt(0)), [0x00a0, 0x0441], text);
    }
});

const CATALOGUE = readCatalogue();
const NAMES = parseTrackNames(readFileSync(TRACK_NAMES_FILE, 'utf8'));

await check('kilometres: to the metre with a comma, and what Intl writes in Bulgarian, for every circuit', () => {
    assert.equal(bgKilometres(5788), '5,788');
    assert.equal(bgKilometres(4300), '4,300', 'the zeros stay');
    assert.equal(bgKilometres(5787.6), '5,788', 'a track file\'s length is not whole');
    assert.equal(CATALOGUE.length, 24);
    if (Intl.NumberFormat.supportedLocalesOf('bg-BG').length === 0) {
        console.log('  no Bulgarian in this Node\'s ICU: not compared with Intl');
        return;
    }
    const intl = new Intl.NumberFormat('bg-BG', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    for (const { slug, length } of CATALOGUE) {
        assert.equal(bgKilometres(length), intl.format(length / 1000), slug);
    }
});

await check('ordinals in the neuter: 1-во, 2-ро, 7-мо, 11-о, 21-во, 100-но', () => {
    const endings = {
        1: 'во', 2: 'ро', 3: 'то', 4: 'то', 5: 'о', 6: 'о', 7: 'мо', 8: 'мо', 9: 'о', 10: 'о',
        11: 'о', 12: 'о', 13: 'о', 14: 'о', 15: 'о', 16: 'о', 17: 'о', 18: 'о', 19: 'о', 20: 'о',
        21: 'во', 22: 'ро', 23: 'то', 24: 'то', 25: 'о', 27: 'мо', 28: 'мо', 30: 'о', 77: 'мо', 99: 'о',
        100: 'но', 101: 'во', 102: 'ро', 107: 'мо', 111: 'о', 112: 'о', 118: 'о', 120: 'о', 121: 'во', 200: 'но', 1000: 'но', 1012: 'о', 1022: 'ро',
    };
    for (const [number, ending] of Object.entries(endings)) {
        assert.equal(bgOrdinal(Number(number)), `${number}-${ending}`);
    }
});

await check('places: every circuit\'s own, in Bulgarian, only where its short name does not say it', () => {
    // The catalogue's Latin `location` (index.json), as Bulgarian writes it.
    const TOWNS = {
        'Monza': 'Монца', 'Spa Francorchamps': 'Спа', 'Silverstone': 'Силвърстоун', 'Monaco': 'Монако', 'Suzuka': 'Сузука',
        'Spielberg': 'Шпилберг', 'Zandvoort': 'Зандворт', 'Sao Paulo': 'Сао Пауло', 'Sakhir': 'Сахир', 'Jeddah': 'Джеда',
        'Melbourne': 'Мелбърн', 'Shanghai': 'Шанхай', 'Miami': 'Маями', 'Imola': 'Имола', 'Barcelona': 'Барселона',
        'Montreal': 'Монреал', 'Budapest': 'Будапеща', 'Baku': 'Баку', 'Singapore': 'Сингапур', 'Austin': 'Остин',
        'Mexico City': 'Мексико Сити', 'Las Vegas': 'Лас Вегас', 'Lusail': 'Лусаил', 'Yas Marina': 'Яс Марина',
    };
    for (const { slug, location } of CATALOGUE) {
        const place = bgPlace(slug);
        assert.equal(place ?? NAMES[slug], TOWNS[location], `${slug}: ${location}`);
        assert.notEqual(place, NAMES[slug], `${slug}: the name says it already`);
    }
    assert.equal(CATALOGUE.filter(({ slug }) => bgPlace(slug) !== null).length, 6);
    assert.equal(bgPlace('no-such-track'), null);
});

await check('a page-shared leaf without imports, Intl or the DOM', () => {
    const source = sourceOf('game/bgFormat.js');
    assert.doesNotMatch(source, /^\s*import\b/m);
    assert.doesNotMatch(withoutComments(source), /\bIntl\b|toLocale|\b(?:window|document|navigator)\b/, 'the same text in Node and in the browser');
    const shared = /PAGE_SHARED_GAME_MODULES = \[([^\]]*)\]/.exec(readFileSync(join(root, 'vite.config.js'), 'utf8'))?.[1] ?? '';
    const leaves = [...shared.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    assert.ok(leaves.includes('bgFormat.js'), 'a lazy dialog may take it: it has a chunk of its own');
    // The analysis is lazy: a module of the page's own chunk here would fold the page out of the Vite manifest.
    const taken = [...sourceOf('Pages/Game/LapAnalysis.vue').matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]);
    assert.deepEqual(taken.filter((path) => path !== 'vue' && !leaves.includes(path.replace('@/game/', ''))), []);
});

// ---------------------------------------------------------------------------
// LapAnalysis.vue
// ---------------------------------------------------------------------------

const dir = mkdtempSync(join(tmpdir(), 'bg-format-'));
const previousWindow = globalThis.window;
try {
    const { descriptor, errors } = parse(sourceOf('Pages/Game/LapAnalysis.vue'), { filename: 'LapAnalysis.vue' });
    assert.deepEqual(errors, []);
    const file = join(dir, 'LapAnalysis.mjs');
    writeFileSync(file, compileScript(descriptor, { id: 'LapAnalysis', inlineTemplate: true }).content
        .replace(/from ['"]vue['"]/g, `from '${import.meta.resolve('vue')}'`)
        .replace(/from ['"]@\/game\/([\w.-]+\.js)['"]/g, (_, name) => `from '${pathToFileURL(join(root, 'resources/js/game', name)).href}'`));
    const { default: LapAnalysis } = await import(pathToFileURL(file).href);
    globalThis.window = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };

    /** The analysis mounted on plain objects: its elements' text and attributes, and what the canvas was last asked to write. */
    const mount = (props) => {
        let written = [];
        const context = new Proxy({}, {
            get: (_, key) => (key === 'clearRect' ? () => {
                written = [];
            } : key === 'fillText' ? (text) => written.push(text) : () => {}),
            set: () => true,
        });
        const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null, ...(type === 'canvas' ? { getContext: () => context } : {}) });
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
                child.parent = parent;
                const at = anchor === null ? -1 : parent.children.indexOf(anchor);
                parent.children.splice(at === -1 ? parent.children.length : at, 0, child);
            },
            remove: (child) => {
                child.parent.children.splice(child.parent.children.indexOf(child), 1);
            },
            patchProp: (target, key, _, next) => {
                target.props[key] = next;
            },
            parentNode: (target) => target.parent,
            nextSibling: (target) => target.parent?.children[target.parent.children.indexOf(target) + 1] ?? null,
        });
        const warnings = [];
        const state = shallowReactive({ ...props });
        const host = node('body');
        const app = renderer.createApp({ render: () => h(LapAnalysis, state) });
        app.config.warnHandler = (message) => warnings.push(message);
        app.mount(host);
        assert.deepEqual(warnings, []);
        const all = (from, type) => [...(from.type === type ? [from] : []), ...from.children.flatMap((child) => all(child, type))];
        const textOf = (from) => (from.text + from.children.map(textOf).join('')).replace(/\s+/g, ' ').trim();
        return {
            state,
            canvas: () => written,
            label: () => all(host, 'canvas')[0].props['aria-label'],
            legend: () => all(host, 'div').filter((element) => element.props.id === 'lap-analysis-legend').map(textOf)[0],
            metrics: () => Object.fromEntries(all(host, 'dt').map((term) => {
                const value = term.parent.children.find((child) => child.type === 'dd');
                return [textOf(term), { text: textOf(value), tone: /text-(emerald|red)-300/.exec(JSON.stringify(value.props.class))?.[1] ?? null }];
            })),
            summary: () => all(host, 'p').map(textOf)[0],
        };
    };

    // 5,788 m of straight and braking, a ghost that loses 0.19 s by the chart's last bin.
    const bins = 579;
    const analysis = {
        length: 5788.2,
        speed: Array.from({ length: bins }, (_, i) => (i % 40 < 8 ? 120.4 : 311.6)),
        brake: Array.from({ length: bins }, (_, i) => (i % 40 < 4 ? 1 : 0)),
        throttle: Array.from({ length: bins }, (_, i) => (i % 40 < 8 ? 0 : 1)),
        ghostSpeed: Array.from({ length: bins }, () => 280),
        delta: Array.from({ length: bins }, (_, i) => (-0.19 * i) / (bins - 1)),
        sectors: [1 / 3, 2 / 3],
    };
    const personal = { kind: 'personal', name: null, lapMs: 81046, sectorsMs: null };

    await check('the analysis names its ghost: „личния дух“, „Чичо Падок“, a rival, „духа“ when the page gives none', () => {
        for (const [target, name] of [
            [personal, 'личния дух'],
            [{ ...personal, kind: 'official', name: 'Чичо Падок' }, 'Чичо Падок'],
            [{ ...personal, kind: 'rival', name: 'Иван П.' }, 'Иван П.'],
            [{ ...personal, kind: 'rival', name: null }, 'духа'],
        ]) {
            const view = mount({ analysis, target, lapMs: 80832 });
            assert.equal(view.metrics()[`Срещу ${name}`].text.replace(/\s/g, ' '), `${MINUS}0,214 с`, name);
            assert.match(view.legend(), new RegExp(`Син пунктир: скоростта на ${name.replace('.', '\\.')}`));
            assert.equal(view.label(), `Графика на скоростта по дистанция, спирачните зони и времето срещу ${name}`);
            assert.ok(view.canvas().includes(`срещу ${name} 1:21.046 · разлика в секунди`), view.canvas().join(' | '));
            assert.ok(view.summary().includes(`Срещу ${name}: `));
        }
    });

    await check('its figure is the lap minus the ghost\'s lap, else the chart\'s last bin; green ahead, red behind, neither when even', () => {
        const figure = (props) => Object.entries(mount({ analysis, ...props }).metrics()).find(([label]) => label.startsWith('Срещу'))[1];
        assert.deepEqual(figure({ target: personal, lapMs: 80832 }), { text: `${MINUS}0,214 с`, tone: 'emerald' });
        assert.deepEqual(figure({ target: personal, lapMs: 82280 }), { text: '+1,234 с', tone: 'red' });
        assert.deepEqual(figure({ target: personal, lapMs: 81046 }), { text: '±0,000 с', tone: null });
        assert.deepEqual(figure({}), { text: `${MINUS}0,190 с`, tone: 'emerald' }, 'a page that gives no target');
        assert.deepEqual(figure({ target: { ...personal, lapMs: null }, lapMs: 80832 }), { text: `${MINUS}0,190 с`, tone: 'emerald' });
        assert.ok(mount({ analysis }).canvas().includes('срещу духа · разлика в секунди'), 'no time to name');
    });

    await check('its numbers: whole km/h, the length and the axis with a comma', () => {
        const view = mount({ analysis, target: personal, lapMs: 80832 });
        assert.equal(view.metrics()['Макс. скорост'].text, '312 км/ч');
        assert.equal(view.metrics()['Средна скорост'].text, '272 км/ч');
        assert.ok(view.canvas().includes('5,788 км'));
        assert.ok(view.canvas().includes('+0,25') && view.canvas().includes(`${MINUS}0,25`), view.canvas().join(' | '));
        assert.doesNotMatch([...view.canvas(), view.summary(), view.legend()].join('\n').replace(/\d:\d\d\.\d{3}/g, ''), /\d\.\d|сек\b|делта|\(s\)/i);
    });

    await check('without a ghost it says nothing of one; a new target is written on the chart', async () => {
        const alone = mount({ analysis: { ...analysis, ghostSpeed: null, delta: null }, target: null, lapMs: 80832 });
        assert.ok(!Object.keys(alone.metrics()).some((label) => label.startsWith('Срещу')));
        assert.equal(alone.label(), 'Графика на скоростта по дистанция и спирачните зони');
        assert.doesNotMatch(`${alone.legend()} ${alone.canvas().join(' ')}`, /дух|срещу/i);

        const view = mount({ analysis, target: null, lapMs: 80832 });
        view.state.target = personal;
        await nextTick();
        assert.ok(view.canvas().includes('срещу личния дух 1:21.046 · разлика в секунди'), view.canvas().join(' | '));
    });
} finally {
    globalThis.window = previousWindow;
    rmSync(dir, { recursive: true, force: true });
}

await check('the share bar\'s Story button says what its tap does', () => {
    assert.match(sourceOf('Components/Game/GameShareBar.vue'), /@click="shareStory"\s*>\s*\{\{ busy === 'story' \? 'Рисува…' : 'Сподели в Story' \}\}\s*<\/button>/);
});

// ---------------------------------------------------------------------------
// Every text a player can read
// ---------------------------------------------------------------------------

/** What no player text holds. „¤“ stands for a value the text prints. */
const RULES = {
    unit: /[\d¤] ?s(?![\p{L}\d])/gu, // the Latin „s“ of seconds
    number: /# ?(?=[\d¤])/g, // „№“ in Bulgarian
    delta: /Δ/g,
    dot: /(?<![\d:.])\d+\.\d+/g, // a decimal dot; a clock's (1:32.550) stays
    ordinal: /¤ ?-(?:[вм]?[ои]|ро|ри|то|ти)(?!\p{L})/gu, // bgOrdinal() knows the endings
};
/** Decimals put together in code; a clock's follow its colon. */
const HAND_MADE = /(?<![:\d])¤\.¤/g;
const CYRILLIC = /\p{Script=Cyrillic}/u;
const TEXT_ATTRIBUTES = new Set(['alt', 'aria-label', 'aria-valuetext', 'label', 'placeholder', 'title']);
/** Elements whose text runs on into the text around them; a space stands where they meet. */
const INLINE = new Set(['a', 'b', 'em', 'i', 'kbd', 'span', 'strong', 'template']);
const NUMBER_CALLS = new Set(['toFixed', 'toLocaleString', 'toPrecision']);

/** Every node of a Babel tree; its comments are not in it. */
function visit(tree, enter) {
    if (Array.isArray(tree)) {
        tree.forEach((child) => visit(child, enter));
        return;
    }
    if (tree === null || typeof tree !== 'object') {
        return;
    }
    if (typeof tree.type === 'string') {
        enter(tree);
    }
    for (const [key, value] of Object.entries(tree)) {
        if (typeof value === 'object' && key !== 'loc' && !key.endsWith('omments')) {
            visit(value, enter);
        }
    }
}

const isNumberCall = (node) => /^(?:Optional)?CallExpression$/.test(node.type) && NUMBER_CALLS.has(node.callee.property?.name);

/**
 * What breaks the rules in a source: a count for each rule broken, and the
 * places. Of code only the Bulgarian literals are texts, and outside the page
 * only those on one line: the others are shaders with Bulgarian comments.
 * `byHand` counts the decimals made without bgFormat.js: on the page's side
 * all of them, elsewhere those inside a Bulgarian text.
 */
function breaches(path, source) {
    const counts = {};
    const places = [];
    const count = (rule, line, text) => {
        counts[rule] = (counts[rule] ?? 0) + 1;
        places.push(`${path}:${line} ${rule}: ${text.trim().slice(0, 90)}`);
    };
    const read = (text, line) => {
        const flat = text.replace(/\s+/g, ' ');
        for (const [rule, pattern] of Object.entries(RULES)) {
            for (const { index } of flat.matchAll(pattern)) {
                count(rule, line, flat.slice(Math.max(0, index - 24), index + 40));
            }
        }
    };
    const pageSide = path.endsWith('.vue') || PAGE_MODULES.has(path);
    const readCode = (tree, line) => visit(tree, (node) => {
        const at = line ?? node.loc?.start.line;
        if (pageSide && isNumberCall(node)) {
            count('byHand', at, `.${node.callee.property.name}()`);
        }
        if (node.type === 'StringLiteral' && CYRILLIC.test(node.value)) {
            read(node.value, at);
        }
        if (node.type === 'TemplateLiteral') {
            const text = node.quasis.map((quasi) => quasi.value.cooked).join('¤');
            if (pageSide) {
                text.match(HAND_MADE)?.forEach(() => count('byHand', at, text));
            }
            if (CYRILLIC.test(text) && (pageSide || !text.includes('\n'))) {
                read(text, at);
                if (!pageSide) {
                    visit(node.expressions, (inner) => isNumberCall(inner) && count('byHand', at, text));
                }
            }
        }
    });
    const readTemplate = (parent) => {
        let text = '';
        for (const child of parent.children ?? []) {
            const line = child.loc.start.line;
            if (child.type === 2) {
                text += child.content;
            } else if (child.type === 5) {
                text += '¤';
                readCode(child.content.ast, line);
            } else if (child.type === 1) {
                for (const prop of child.props) {
                    if (prop.type === 7) {
                        readCode([prop.exp?.ast, prop.forParseResult?.source?.ast], line);
                    } else if (TEXT_ATTRIBUTES.has(prop.name)) {
                        read(prop.value?.content ?? '', line);
                    }
                }
                const inner = readTemplate(child);
                if (INLINE.has(child.tag)) {
                    text += ` ${inner} `;
                } else {
                    text += '\n';
                    read(inner, line);
                }
            }
        }
        return text;
    };

    if (path.endsWith('.vue')) {
        const { descriptor, errors } = parse(source, { filename: path });
        assert.deepEqual(errors, [], path);
        for (const script of [descriptor.script, descriptor.scriptSetup]) {
            readCode(script && babelParse(script.content, { sourceType: 'module', startLine: script.loc.start.line }).program.body);
        }
        read(readTemplate(descriptor.template?.ast ?? {}), 1);
    } else if (CYRILLIC.test(source)) {
        readCode(babelParse(source, { sourceType: 'module' }).program.body);
    }
    return { counts, places };
}

/** The modules whose every number is on the page or on a card; the rest of resources/js/game draws the world. */
const PAGE_MODULES = new Set(['bgFormat', 'failureCopy', 'firstRun', 'format', 'lapTargets', 'lapTiers', 'raceLevels', 'shareCard', 'shareLinks'].map((name) => `game/${name}.js`));

/** Made by hand and right: what a clock shows, a date, an SVG path, and whole thousands on a HUD the server never renders. */
const BY_HAND = {
    'Pages/Game/Index.vue': 4, // a sector, the outline's path (2), the revs
    'game/format.js': 2, // a lap, a sector
    'game/lapTargets.js': 1, // a date („24.10“)
    'game/shareCard.js': 1, // a sector
};

/** What still breaks the rules (step 7 W6). Whoever changes a text takes its line out: empty when the wave has landed. */
const OPEN = {};

await check('the scan finds what it looks for, and leaves clocks, colours and comments alone', () => {
    const found = (template, script = '') => breaches('X.vue', `<script setup>\n${script}\n</script>\n<template>${template}</template>`).counts;
    assert.deepEqual(found('<p>+{{ n }} s за завой</p>'), { unit: 1 });
    assert.deepEqual(found('<p><span>{{ n }}</span> s<b>, {{ m }}s</b></p>'), { unit: 2 });
    assert.deepEqual(found('<li><span>+{{ n }} s</span>\n<span>{{ time }}</span></li>'), { unit: 1 }, 'the next cell is no part of the unit');
    assert.deepEqual(found('<p :title="`Клип ${n} s`">Ход</p>'), { unit: 1 });
    assert.deepEqual(found('<p v-for="o in [{ l: `${n} s до финала` }]">{{ o.l }}</p>'), { unit: 1 });
    assert.deepEqual(found('<p>{{ won ? `№${n}` : `Позиция #${n}` }}</p>'), { number: 1 });
    assert.deepEqual(found('<p title="Позиция #3">м Δ</p>'), { number: 1, delta: 1 });
    assert.deepEqual(found('<p>+0.5 с</p>', 'const text = `зад теб с ${gap.toFixed(1)}`;'), { dot: 1, byHand: 1 });
    assert.deepEqual(found('<p>{{ (km / 1000).toFixed(3) }} км</p>', 'const delta = `${sign}${n / 10 | 0}.${n % 10}`;'), { byHand: 2 });
    assert.deepEqual(found('<p>Това е <span>{{ rank }}-то</span> време, 1-во място</p>'), { ordinal: 1 });
    assert.deepEqual(found(
        '<p class="text-[#e10600] duration-0.5s"><b>{{ i }}.</b> <i>{{ name }}</i> Обиколка 1:32.550 · −0,4 с · №3 <!-- 5 s, #3 --></p>',
        "// +5 s, Δ\nconst colour = '#34d399';\nconst clock = `Време ${m}:${s}.${ms}`;\nconst label = 'S1 спирачка';",
    ), {});
    assert.deepEqual(breaches('game/x.js', "say(`${name} е на ${t.toFixed(1)} s зад теб`); const glsl = `// 0.5 s сянка\nx = ${a.toFixed(4)};`;").counts, { unit: 1, byHand: 1 });
});

await check('no Latin „s“, „#“, „Δ“ or decimal dot in the game\'s texts, no decimals made by hand', () => {
    const files = [
        ...['Pages/Game', 'Components/Game'].flatMap((folder) => readdirSync(join(root, 'resources/js', folder), { recursive: true })
            .map((name) => `${folder}/${name.replaceAll('\\', '/')}`)).filter((path) => path.endsWith('.vue')),
        ...readdirSync(join(root, 'resources/js/game')).filter((name) => name.endsWith('.js')).map((name) => `game/${name}`),
    ].sort();
    assert.ok(files.length > 100 && files.includes('Pages/Game/Index.vue') && files.includes('Components/Game/icons/GameIcon.vue') && files.includes('game/Game.js'));
    const found = {};
    const places = [];
    for (const path of files) {
        const { counts, places: here } = breaches(path, sourceOf(path));
        const byHand = (counts.byHand ?? 0) - (BY_HAND[path] ?? 0);
        const open = { ...counts, byHand };
        if (byHand === 0) {
            delete open.byHand;
        }
        if (Object.keys(open).length > 0) {
            found[path] = open;
            places.push(...here);
        }
    }
    // The places name every find in those files, also the ones BY_HAND lets stand.
    assert.deepEqual(found, OPEN, `\n${places.join('\n')}\n${JSON.stringify(found, null, 4)}`);
});

console.log(`Bulgarian format: ${checks} checks passed.`);
