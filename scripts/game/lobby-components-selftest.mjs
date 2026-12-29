/**
 * The lobby's new parts (step 7 W5.5, W5.9–W5.12, H2) and the hero, compiled
 * from their SFCs and rendered on the server renderer, as /game's SSR renders
 * the lobby first:
 *
 * - each one compiles and renders without a Vue warning;
 * - the track card is one <button type="button"> with data-track-slug, the
 *   Bulgarian title with the official name small, the place in Bulgarian where
 *   the name does not say it (W6.9), the week badge's two words,
 *   the free badge, the real lap record, the season and Tsolov chips; the
 *   page's own listeners (@pointerenter, @focus) reach that button, and a
 *   click emits start(slug);
 * - the board's row 0, the empty board's button, the steering icon, the
 *   prediction line (a user, a guest), the hotlap toast and the reaction
 *   readout (live regions that stay in the DOM), the lite-mode offer;
 * - Bulgarian copy without "F1" or emoji; no state, no browser globals and
 *   no storage in any of them, so the server and the browser render the same.
 *
 * Then the site around the game, compiled the same way:
 *
 * - no page can draw a Teleport first: the server's HTML has no place for it,
 *   and Vue, looking for one, takes the whole #app off the page (25.12.2026,
 *   every direct load of /game). Checked in the templates of all pages;
 * - the stage's sliders and „Графика“ give the keys back to the car;
 * - on the game's page the header's sign-in and sign-up lead back to the game;
 * - the notice of new badges sends the ones it showed, and lies over the
 *   header and under the stage;
 * - the Google button in a browser inside another app: words in its place,
 *   after the first drawing.
 *
 *   node scripts/game/lobby-components-selftest.mjs
 *
 * The listeners are read from a mount on Vue's custom renderer with plain
 * objects as the host: the server renderer drops listeners, and the laptop
 * that runs this has no DOM.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const COMPONENTS = 'resources/js/Components/Game';
// Children before the parents that import them.
const LEAVES = [
    'GameSeasonChip', 'GameSteerIcon', 'GameBoardTargetRow', 'GameBoardEmpty', 'GamePredictionLine',
    'GameHotlapToast', 'GameReactionReadout', 'GameLiteOffer',
];
const NEW_COMPONENTS = [...LEAVES, 'GameTrackCard'];
const MINUS = '−';
const EMOJI = /\p{Emoji_Presentation}|\u{FE0F}/u;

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

const sourceOf = (name) => readFileSync(join(root, COMPONENTS, `${name}.vue`), 'utf8');
const withoutComments = (code) => code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/<!--[\s\S]*?-->/g, '');

const require = createRequire(import.meta.url);
const { babelParse, parse, compileScript, compileTemplate, walkIdentifiers } = await import('vue/compiler-sfc');
const { createRenderer, createSSRApp, h, nextTick, reactive } = await import('vue');
const { renderToString } = await import('vue/server-renderer');
const vueUrl = pathToFileURL(require.resolve('vue')).href;

const dir = mkdtempSync(join(tmpdir(), 'lobby-components-'));
const components = {};
try {
    /**
     * An SFC as an ES module in the temp dir: `vue`, `@/game/…` and the
     * children's `@/Components/Game/….vue` point at files.
     */
    const compile = async (name) => {
        const filename = `${name}.vue`;
        const { descriptor, errors } = parse(sourceOf(name), { filename });
        assert.deepEqual(errors, [], `${filename} parses`);
        let code;
        if (descriptor.script || descriptor.scriptSetup) {
            code = compileScript(descriptor, { id: name, inlineTemplate: true }).content;
        } else {
            const template = compileTemplate({ source: descriptor.template.content, filename, id: name });
            assert.deepEqual(template.errors, [], `${filename} compiles`);
            code = `${template.code}\nexport default { __name: '${name}', render };`;
        }
        code = code
            .replace(/from ['"]vue['"]/g, `from '${vueUrl}'`)
            .replace(/from ['"]@\/game\/([\w.-]+\.js)['"]/g, (_, file) => `from '${pathToFileURL(join(root, 'resources/js/game', file)).href}'`)
            .replace(/from ['"]@\/Components\/Game\/(\w+)\.vue['"]/g, (_, child) => {
                assert.ok(components[child], `${filename} imports ${child}.vue, compiled first`);
                return `from '${pathToFileURL(join(dir, `${child}.mjs`)).href}'`;
            });
        assert.doesNotMatch(code, /from ['"]@\//, `${filename}: no other alias import to resolve`);
        const file = join(dir, `${name}.mjs`);
        writeFileSync(file, code);
        components[name] = (await import(pathToFileURL(file).href)).default;
    };

    const warnings = [];
    const warn = (message) => warnings.push(message);
    /** The server's HTML without its comments (the v-if and fragment markers). `prepare(app)`: what a part of the site needs around it. */
    const render = async (name, props = {}, prepare = () => {}) => {
        const app = createSSRApp({ render: () => h(components[name], props) });
        app.config.warnHandler = warn;
        prepare(app);
        const html = await renderToString(app);
        assert.deepEqual(warnings.splice(0), [], `${name} renders without a Vue warning`);
        return html.replace(/<!--[\s\S]*?-->/g, '');
    };

    /** A mount on plain objects: the element tree with each element's props, listeners included. */
    const mount = (name, props, prepare = () => {}) => {
        const insert = (child, parent, anchor = null) => {
            child.parent = parent;
            const at = anchor === null ? -1 : parent.children.indexOf(anchor);
            if (at === -1) {
                parent.children.push(child);
            } else {
                parent.children.splice(at, 0, child);
            }
        };
        const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null });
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
                const siblings = child.parent?.children;
                if (siblings) {
                    siblings.splice(siblings.indexOf(child), 1);
                }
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
            insertStaticContent: (content, parent, anchor) => {
                const inserted = node('#static', content);
                insert(inserted, parent, anchor);
                return [inserted, inserted];
            },
        });
        const host = node('#root');
        const app = renderer.createApp({ render: () => h(components[name], props) });
        app.config.warnHandler = warn;
        prepare(app);
        app.mount(host);
        assert.deepEqual(warnings.splice(0), [], `${name} mounts without a Vue warning`);
        return host.children[0];
    };
    const buttonsIn = (element) => (element.type === 'button' ? [element] : element.children.flatMap(buttonsIn));

    await check('every new component and the hero compile (children first, then the card and the hero)', async () => {
        for (const name of [...NEW_COMPONENTS, 'GameLobbyHero']) {
            await compile(name);
        }
    });

    await check('no state, no browser globals or storage, no timers: the server and the browser render the same', () => {
        for (const name of [...NEW_COMPONENTS, 'GameLobbyHero']) {
            const script = withoutComments(sourceOf(name).match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? '');
            assert.doesNotMatch(script, /\b(ref|reactive|shallowRef|watch|watchEffect|onMounted|onBeforeMount|onUpdated|onBeforeUnmount|onUnmounted|inject|provide)\s*\(/, `${name}: no state or lifecycle`);
            assert.doesNotMatch(script, /\b(window|document|navigator|localStorage|sessionStorage|setTimeout|setInterval|requestAnimationFrame|fetch)\b/, `${name}: no browser globals`);
            const template = withoutComments(sourceOf(name).match(/<template>([\s\S]*)<\/template>/)?.[1] ?? '');
            assert.doesNotMatch(template, /\bautofocus\b/i, `${name}: nothing takes the focus`);
        }
    });

    await check('copy: no "F1" and no emoji in any new component or the hero', () => {
        for (const name of [...NEW_COMPONENTS, 'GameLobbyHero']) {
            const source = sourceOf(name);
            assert.doesNotMatch(source, /\bF1\b/, `${name}: no F1`);
            assert.doesNotMatch(source, EMOJI, `${name}: no emoji`);
        }
    });

    const monza = { slug: 'monza', name: 'Autodromo Nazionale Monza', location: 'Monza', length: 5788, elevation: 17.2 };
    const card = {
        track: monza,
        nameBg: 'Монца',
        index: 2,
        outline: 'M 18 55 C 18 25 38 10 62 18 Z',
        presetLabel: 'Дневна',
        backdropLabel: 'Парк',
        loading: false,
        week: true,
        weekTrackKind: 'race',
        season: { slug: 'monza', round: 16, dateUtc: '2026-09-06T13:00:00+00:00', status: 'next' },
        lapRecord: { time: '1:21.046', driver: 'Рубенс Барикело', year: 2004 },
        free: true,
        tsolov: true,
    };

    await check('W5.9: the card is the button, with the Bulgarian title, the official name small, the badges and the record', async () => {
        const html = await render('GameTrackCard', { ...card, 'data-probe': 'fallthrough' });
        assert.match(html, /^<button type="button"/, 'the root is the card button');
        assert.match(html, /<\/button>$/);
        assert.equal((html.match(/<button/g) ?? []).length, 1, 'one button: nothing interactive inside it');
        assert.doesNotMatch(html, /<a\s/);
        const open = html.slice(0, html.indexOf('>') + 1);
        assert.match(open, /data-track-slug="monza"/);
        assert.match(open, /aria-label="Карай на Монца"/);
        assert.match(open, /aria-describedby="track-info-monza"/);
        assert.match(open, /data-probe="fallthrough"/, 'attributes fall through to the button');
        assert.doesNotMatch(open, /\sdisabled(?=[\s>=])/);
        assert.match(html, /id="track-info-monza"/);
        assert.match(html, />\s*03\s*</, 'the grid number from 1');
        assert.match(html, /Монца\s*<span class="track-card-official[^"]*">Autodromo Nazionale Monza<\/span>/, 'the Bulgarian title, the official name small');
        assert.match(html, />\s*Уикендът\s*</);
        assert.doesNotMatch(html, /Зимна купа/);
        assert.match(html, />Кръг 16 · 6 сеп</, 'the season chip in Sofia');
        assert.match(html, />№1 е свободно</);
        assert.match(html, />Тук кара и Никола Цолов · Формула 2</);
        assert.match(html, /Реалният рекорд <span[^>]*>1:21\.046<\/span> · Рубенс Барикело \(2004\)/);
        assert.match(html, />\s*5,788\s*</, 'the length stays');

        const rotation = await render('GameTrackCard', { ...card, weekTrackKind: 'rotation', loading: true });
        assert.match(rotation, />\s*Зимна купа\s*</, 'an off-season rotation week carries the series\' name');
        assert.match(rotation.slice(0, rotation.indexOf('>') + 1), /\sdisabled(?=[\s>=])/, 'disabled while a track loads');

        const plain = await render('GameTrackCard', { ...card, nameBg: '', week: false, season: null, lapRecord: null, free: false, tsolov: false });
        assert.match(plain, /aria-label="Карай на Autodromo Nazionale Monza"/, 'the catalogue name without a Bulgarian one');
        assert.doesNotMatch(plain, /track-card-official/, 'one name when they are equal');
        for (const absent of ['Уикендът', 'Зимна купа', 'Кръг', '№1 е свободно', 'Цолов', 'Реалният рекорд']) {
            assert.equal(plain.includes(absent), false, absent);
        }
    });

    await check('W6.9: the place in Bulgarian, only where the name does not say it; the numbers in Bulgarian', async () => {
        const ring = { slug: 'red_bull_ring', name: 'Red Bull Ring', location: 'Spielberg', length: 4318, elevation: 63.4 };
        const withPlace = await render('GameTrackCard', { ...card, track: ring, nameBg: 'Ред Бул Ринг', week: false });
        assert.match(withPlace, /aria-label="Карай на Ред Бул Ринг, Шпилберг"/);
        assert.match(withPlace, /Ред Бул Ринг\s*<span class="track-card-official[^"]*">Red Bull Ring · Шпилберг<\/span>/);
        assert.match(withPlace, />\s*4,318\s*</);
        assert.match(withPlace, />63<\/span><span class="[^"]*">м денивелация<\/span>/);
        const without = await render('GameTrackCard', { ...card, week: false });
        assert.match(without, />Autodromo Nazionale Monza<\/span>/, 'Монца is the place');
        for (const html of [withPlace, without]) {
            assert.doesNotMatch(html, /track-card-head/, 'the cards of a row are equally high: only the week\'s has a line over its name');
        }
        assert.match(await render('GameTrackCard', card), /<div class="track-card-head[^"]*"><div class="[^"]*">.*?Уикендът\s*<\/div><\/div>/s);
        assert.match(await render('GameLobbyHero', { track: ring, trackName: 'Ред Бул Ринг' }), />Ред Бул Ринг<\/h2><p [^>]*>Red Bull Ring · Шпилберг<\/p>.*>4,318</s);
        assert.match(await render('GameLobbyHero', { track: monza, trackName: 'Монца' }), />Монца<\/h2><p [^>]*>Autodromo Nazionale Monza<\/p>/);
        assert.doesNotMatch(withPlace + without, /Spielberg|>\s*Monza\s*</, 'the catalogue\'s Latin place is nowhere');
    });

    await check('the card: the page\'s @pointerenter and @focus reach its button, and a click emits start(slug)', () => {
        const Card = components.GameTrackCard;
        assert.deepEqual(Card.emits, ['start'], 'only start is declared, so the page\'s other listeners are attributes');
        assert.notEqual(Card.inheritAttrs, false, 'attributes fall through');
        const source = sourceOf('GameTrackCard');
        assert.doesNotMatch(source, /inheritAttrs/);
        assert.match(source, /<template>\s*<button\s+type="button"\s+:disabled="loading"/, 'the template\'s root is the button');

        const started = [];
        const hover = () => {};
        const focus = () => {};
        const button = mount('GameTrackCard', { ...card, onPointerenter: hover, onFocus: focus, onStart: (slug) => started.push(slug) });
        assert.equal(button.type, 'button');
        assert.equal(button.props.onPointerenter, hover);
        assert.equal(button.props.onFocus, focus);
        assert.equal(button.props['data-track-slug'], 'monza');
        assert.equal(buttonsIn(button).length, 1);
        button.props.onClick();
        assert.deepEqual(started, ['monza']);
    });

    await check('the card\'s phone row: a fixed height of 8rem (≤ 10rem) below Tailwind\'s sm; the inner rules carried', () => {
        const style = sourceOf('GameTrackCard').match(/<style scoped>([\s\S]*?)<\/style>/)?.[1] ?? '';
        const phone = style.match(/@media not all and \(min-width: 640px\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
        const height = phone.match(/\.track-card-main \{[^}]*?[\s;]height: ([\d.]+)rem;/);
        assert.ok(height, 'the phone row has a fixed height');
        assert.ok(Number(height[1]) <= 10, `${height[1]}rem ≤ 10rem`);
        for (const rule of ['.track-card-visual {', '.track-card-copy {', '.track-card-name {', '.track-card-grid {', '.track-card-outline {', '.track-card:hover .track-card-outline,', '.track-card:focus-within .track-card-arrow {']) {
            assert.ok(style.includes(rule), rule);
        }
        assert.match(style, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.track-card-outline,\s*\.track-card-arrow \{\s*transition: none;/);
    });

    await check('W5.10: row 0 is Чичо Падок with „Цел“ and his time; nothing without a target', async () => {
        const html = await render('GameBoardTargetRow', { lapMs: 81046 });
        assert.match(html, /^<li /);
        assert.match(html, />Цел<\/span>\s*Чичо Падок/);
        assert.match(html, />1:21\.046</);
        assert.doesNotMatch(await render('GameBoardTargetRow', { lapMs: null }), /<li/);
        assert.doesNotMatch(await render('GameBoardTargetRow', { lapMs: 0 }), /<li/);
    });

    await check('W5.10: the empty board is a button „Карай и вземи №1“ that emits start(slug)', async () => {
        const html = await render('GameBoardEmpty', { slug: 'monza' });
        assert.match(html, /^<button type="button" class="[^"]*\bmin-h-11\b/);
        assert.match(html, />\s*Карай и вземи №1\s*</);
        const started = [];
        const button = mount('GameBoardEmpty', { slug: 'monza', onStart: (slug) => started.push(slug) });
        button.props.onClick();
        assert.deepEqual(started, ['monza']);
    });

    await check('W5.10: the steering icon has role="img" and its label; nothing for none or an unknown class', async () => {
        assert.match(await render('GameSteerIcon', { steerClass: 'digital' }), /^<svg[^>]*role="img"[^>]*aria-label="Управление: Бутони или клавиши"/);
        assert.match(await render('GameSteerIcon', { steerClass: 'analog' }), /^<svg[^>]*role="img"[^>]*aria-label="Управление: Аналогово \(геймпад, наклон\)"/);
        for (const steerClass of [null, 'mixed']) {
            assert.doesNotMatch(await render('GameSteerIcon', { steerClass }), /<svg/, String(steerClass));
        }
    });

    await check('W5.11: the prediction line for a user and for a guest; nothing without a CTA or a link', async () => {
        const user = await render('GamePredictionLine', { cta: { raceNameBg: 'Гран при на Австралия', lockAtUtc: '2027-03-07T04:00:00+00:00', guest: false, url: '/races/1' } });
        assert.match(user, /^<a href="\/races\/1"/);
        assert.match(user, /Не си прогнозирал: Гран при на Австралия · Заключва се 07\.03, 06:00/);
        const guest = await render('GamePredictionLine', { cta: { raceNameBg: 'Гран при на Австралия', lockAtUtc: null, guest: true, url: '/register' } });
        assert.match(guest, /^<a href="\/register"/);
        assert.match(guest, /Лигата на прогнозите · Регистрирай се и прогнозирай/);
        assert.doesNotMatch(guest, /Заключва/);
        const noLock = await render('GamePredictionLine', { cta: { raceNameBg: 'Гран при на Австралия', lockAtUtc: null, guest: false, url: '/races/1' } });
        assert.match(noLock, /Не си прогнозирал: Гран при на Австралия\s*<span/);
        assert.doesNotMatch(await render('GamePredictionLine', { cta: null }), /<a/);
        assert.doesNotMatch(await render('GamePredictionLine', { cta: { raceNameBg: 'Х', lockAtUtc: null, guest: false } }), /<a/, 'no url, no line');
    });

    await check('H2: the Tsolov chip', async () => {
        assert.match(await render('GameTrackCard', card), /<span[^>]*>Тук кара и Никола Цолов · Формула 2<\/span>/);
    });

    await check('W5.12: the toast and the readout keep their live region when empty; the toast never blocks', async () => {
        const region = /^<div role="status" aria-live="polite" class="pointer-events-none">/;
        const empty = await render('GameHotlapToast', { lapMs: null, deltaMs: null });
        assert.match(empty, region);
        assert.doesNotMatch(empty, /<p/);
        const faster = await render('GameHotlapToast', { lapMs: 81046, deltaMs: -214 });
        assert.match(faster, region);
        assert.match(faster, /1:21\.046\s*<span class="text-emerald-300">−0,214<\/span>/);
        assert.ok(faster.includes(MINUS));
        assert.match(await render('GameHotlapToast', { lapMs: 81046, deltaMs: 1902 }), /<span class="text-red-300">\+1,902<\/span>/);
        const first = await render('GameHotlapToast', { lapMs: 81046, deltaMs: null });
        assert.match(first, /1:21\.046/);
        assert.doesNotMatch(first, /<span/, 'no delta on the first lap');
        for (const html of [empty, faster, first]) {
            assert.doesNotMatch(html, /<button|<a\s/, 'no button or link in the toast');
        }

        const silent = await render('GameReactionReadout', { reactionMs: null });
        assert.match(silent, region);
        assert.doesNotMatch(silent, /<p/);
        assert.match(await render('GameReactionReadout', { reactionMs: 210 }), />\s*Реакция 0,21\u00a0с\s*</);
    });

    await check('W5.5: the offer is an alert with „Пробвай лекия режим“ (accept) and „Не сега“ (dismiss), no autofocus', async () => {
        const html = await render('GameLiteOffer');
        assert.match(html, /^<div role="alert"/);
        assert.match(html, />Играта върви накъсано на това устройство\.</);
        const buttons = [...html.matchAll(/<button type="button" class="([^"]*)">\s*([^<]*?)\s*<\/button>/g)];
        assert.deepEqual(buttons.map((match) => match[2]), ['Пробвай лекия режим', 'Не сега']);
        for (const [, classes] of buttons) {
            assert.match(classes, /\bmin-h-11\b/, 'a 44 px touch target');
        }
        assert.doesNotMatch(html, /autofocus/);
        const answers = [];
        const offer = mount('GameLiteOffer', { onAccept: () => answers.push('accept'), onDismiss: () => answers.push('dismiss') });
        for (const button of buttonsIn(offer)) {
            button.props.onClick();
        }
        assert.deepEqual(answers, ['accept', 'dismiss']);
    });

    await check('the hero: the circuit\'s title in Bulgarian with the official name small, the season chip and the prediction line', async () => {
        const hero = {
            track: monza,
            trackName: 'Монца',
            trackCount: 24,
            outline: 'M 18 55 C 18 25 38 10 62 18 Z',
            season: { slug: 'monza', round: 16, dateUtc: '2026-09-06T13:00:00+00:00', status: 'next' },
            prediction: { raceNameBg: 'Гран при на Италия', lockAtUtc: '2026-09-05T13:00:00+00:00', guest: false, url: '/races/16' },
        };
        const html = await render('GameLobbyHero', hero);
        assert.match(html, /<h2 class="[^"]*">Монца<\/h2>\s*<p class="[^"]*">Autodromo Nazionale Monza<\/p>/);
        assert.match(html, />Кръг 16 · 6 сеп</);
        assert.match(html, /<a href="\/races\/16" class="[^"]*\bhero-copy\b[^"]*">Не си прогнозирал: Гран при на Италия · Заключва се 05\.09, 16:00/);
        assert.match(html, /aria-label="Карай сега на Монца"/);

        const before = await render('GameLobbyHero', { ...hero, trackName: '', season: null, prediction: null });
        assert.match(before, /<h2 class="[^"]*">Autodromo Nazionale Monza<\/h2>/, 'the catalogue name without a Bulgarian one');
        assert.doesNotMatch(before, /Кръг|прогноз/);
        assert.match(before, /aria-label="Карай сега на Autodromo Nazionale Monza"/);
    });

    // ── The site around the game ────────────────────────────────────────────

    const JS = join(root, 'resources/js');
    const files = new Map(readdirSync(JS, { recursive: true }).map((path) => path.replaceAll('\\', '/'))
        .filter((path) => path.endsWith('.vue')).map((path) => [path, readFileSync(join(JS, path), 'utf8')]));
    const byName = new Map([...files.keys()].map((path) => [basename(path, '.vue'), path]));

    /**
     * The Teleports a component may draw first, its children's included. A tag
     * is left out only where the first values of the script's own refs close
     * its v-if (or its v-else); a condition that needs more closes nothing.
     */
    const firstTeleports = (path, source = files.get(path), trail = []) => {
        const { descriptor } = parse(source, { filename: path });
        const script = `${descriptor.script?.content ?? ''}\n${descriptor.scriptSetup?.content ?? ''}`;
        const first = Object.fromEntries([...script.matchAll(/^const (\w+) = (?:shallowRef|ref)\((null|false|true|0|'')\);/gm)].map((match) => [match[1], JSON.parse(match[2].replace("''", '""'))]));
        const known = Object.keys(first);
        const valueOf = (expression) => Boolean(new Function(...known, `return (${expression});`)(...Object.values(first)));
        /** true or false at the first drawing; null: not known from here. */
        const firstly = (expression) => {
            const names = new Set();
            walkIdentifiers(babelParse(`(${expression})`, { sourceType: 'module' }), (node) => names.add(node.name));
            if ([...names].every((name) => known.includes(name))) {
                return valueOf(expression);
            }
            // „a && b“ is false with its first ref, whatever the rest.
            const lead = expression.split('&&')[0].trim();

            return !expression.includes('||') && known.includes(lead.replace(/^!/, '')) && !valueOf(lead) ? false : null;
        };
        const imported = new Map([
            ...[...script.matchAll(/import (\w+) from ['"]@\/([\w/]+\.vue)['"]/g)], ...[...script.matchAll(/^const (\w+) = [^;]*?import\(['"]@\/([\w/]+\.vue)['"]\)/gm)],
        ].map((match) => [match[1], match[2]]));
        const conditionOf = (node) => node.props?.find((prop) => prop.type === 7 && ['if', 'else-if', 'else'].includes(prop.name));
        const walk = (node) => {
            const found = [];
            let before = []; // the conditions of the same chain: a v-else is closed by a true one
            for (const child of (node.children ?? []).filter((entry) => entry.type === 1)) {
                const condition = conditionOf(child);
                before = condition?.name.startsWith('else') ? before : [];
                const closed = before.includes(true) || (condition?.exp && firstly(condition.exp.content) === false);
                before = condition?.exp ? [...before, firstly(condition.exp.content)] : [];
                if (closed) {
                    continue;
                }
                const file = imported.get(child.tag) ?? byName.get(child.tag);
                const inside = file && !trail.includes(file) ? firstTeleports(file, files.get(file), [...trail, file]) : [];
                found.push(...(/^teleport$/i.test(child.tag) ? [`${path}:${child.loc.start.line}`] : []), ...inside, ...walk(child));
            }

            return found;
        };

        return walk(descriptor.template?.ast ?? {});
    };

    await check('no page draws a Teleport first: the server has no place for it, and the browser would drop #app', () => {
        const page = 'Pages/Game/Index.vue';
        assert.ok(files.has(page) && files.size > 100, `${files.size} files`);
        // The controls: the page as it was, a child that teleports, and what is closed at first.
        const probe = (template, script = 'const note = ref(null);\nconst open = ref(false);') => firstTeleports('Probe.vue', `<script setup>\n${script}\n</script>\n<template>${template}</template>`).length;
        assert.equal(probe('<div><Teleport to="body"><p v-if="note && !open">x</p></Teleport></div>'), 1, 'the condition inside is no help');
        assert.equal(probe('<Teleport v-if="!note" to="body" />'), 1);
        assert.equal(probe('<Teleport v-if="props.shown" to="body" />'), 1, 'not known to be closed');
        assert.equal(probe('<Panel />', "import Panel from '@/Components/Game/GameFailurePanel.vue';"), 1, 'the child\'s own');
        assert.equal(probe('<Panel v-if="note" />', "import Panel from '@/Components/Game/GameFailurePanel.vue';\nconst note = ref(null);"), 0);
        assert.equal(probe('<Teleport v-if="note && !open" to="body" />'), 0);
        assert.equal(probe('<i v-if="!open" /><b v-else><Teleport to="body" /></b>'), 0);
        assert.equal(probe('<i v-if="open" /><b v-else><Teleport to="body" /></b>'), 1);
        assert.equal(probe('<i v-if="props.x" /><b v-else><Teleport to="body" /></b>'), 1);
        assert.equal(probe('<Teleport v-if="note && open || props.x" to="body" />'), 1);

        for (const path of files.keys()) {
            if (/^(Pages|Layouts)\//.test(path)) {
                assert.deepEqual(firstTeleports(path), [], `${path}: give the <Teleport> itself a v-if that starts with a ref(null) or ref(false) of its script`);
            }
        }
        // In a script there is one, and it is drawn only for a finished run.
        const scripted = [...files].flatMap(([path, source]) => [...source.matchAll(/\bh\(Teleport\b/g)].map(() => path));
        assert.deepEqual(scripted, [page]);
        const fallback = files.get(page).replaceAll('\r\n', '\n').match(/\nconst lazyFallback = [\s\S]*?\n\};\n/)[0];
        assert.ok(fallback.includes('h(Teleport,') && fallback.indexOf('return null;') < fallback.indexOf('h(Teleport,'), 'nothing before the result');
    });

    await check('a slider or a menu on the stage lets go of the keys once the mouse is done: the arrows drive the car again', () => {
        // keyboard.js leaves every key to an input or a select that has the focus.
        const inside = (node) => (node.children ?? []).filter((child) => child.type === 1).flatMap((child) => [child, ...inside(child)]);
        const attribute = (element, name) => element.props.find((prop) => prop.type === 6 && prop.name === name)?.value.content;
        const letsGo = (element, event) => element.props.some((prop) => prop.type === 7 && prop.name === 'on' && prop.arg?.content === event && prop.exp?.content.includes('$event.target.blur()'));
        const controls = inside(parse(files.get('Pages/Game/Index.vue')).descriptor.template.ast)
            .filter((element) => element.tag === 'select' || (element.tag === 'input' && attribute(element, 'type') === 'range'));
        assert.deepEqual(controls.map((element) => [attribute(element, 'aria-label'), letsGo(element, element.tag === 'select' ? 'change' : 'pointerup')]), [
            ['Зрително поле', true], ['Сила на звука', true], ['Графика', true],
            ['Позиция в повторението', false], // no car to drive there: the arrows stay with the line
        ]);
    });

    const visits = [];
    const page = reactive({ component: 'Home', url: '/', props: {} });
    globalThis.siteStandIns = {
        usePage: () => page,
        router: { post: (...visit) => visits.push(visit) },
        Link: { props: ['href'], render() { return h('a', { href: this.href }, this.$slots.default?.()); } },
    };
    writeFileSync(join(dir, 'inertia.mjs'), 'export const { Link, router, usePage } = globalThis.siteStandIns;');
    writeFileSync(join(dir, 'Nothing.mjs'), 'export default { render: () => null };');
    /** A component of the site: Inertia is the stand-in above, the components it holds draw nothing. */
    const compileSite = async (path) => {
        const name = basename(path, '.vue');
        const { descriptor } = parse(files.get(path), { filename: `${name}.vue` });
        const code = compileScript(descriptor, { id: name, inlineTemplate: true }).content
            .replace(/from ['"]vue['"]/g, `from '${vueUrl}'`)
            .replace(/from ['"]@inertiajs\/vue3['"]/g, "from './inertia.mjs'")
            .replace(/from ['"]@\/(utils\/\w+)['"]/g, (_, file) => `from '${pathToFileURL(join(JS, `${file}.js`)).href}'`)
            .replace(/from ['"]@\/[\w/]+\.vue['"]/g, "from './Nothing.mjs'");
        writeFileSync(join(dir, `${name}.mjs`), code);
        components[name] = (await import(pathToFileURL(join(dir, `${name}.mjs`)).href)).default;

        return name;
    };
    const route = (name, query = {}) => `/${name}${query.src ? `?src=${query.src}` : ''}`;
    const inSite = (app) => {
        app.config.globalProperties.route = route;
        app.provide('route', route);
    };
    const textOf = (element) => element.text + element.children.map(textOf).join('');
    const all = (element) => [element, ...element.children.flatMap(all)];

    await check('the header of the game\'s page: „Вход“ and „Регистрация“ lead back to the game; elsewhere they are the plain ones', async () => {
        globalThis.route = (name) => (name === undefined ? { has: () => true } : route(name));
        const layout = await compileSite('Layouts/PublicLayout.vue');
        const linksOn = async (component) => {
            Object.assign(page, { component, url: '/', props: { auth: { user: null }, features: {} } });
            const html = await render(layout, {}, inSite);

            return ['Вход', 'Регистрация'].map((label) => html.match(new RegExp(`<a href="([^"]*)"[^>]*>\\s*${label}\\s*</a>`))[1]);
        };
        assert.deepEqual(await linksOn('Game/Index'), ['/game/save-lap', '/register?src=game']);
        for (const component of ['Home', 'Game/Announcement']) {
            assert.deepEqual(await linksOn(component), ['/login', '/register'], component);
        }
    });

    await check('the notice of new badges: closing it sends the badges it showed; it lies over the header and under the stage', async () => {
        globalThis.route = route;
        const toast = await compileSite('Components/Profile/BadgeAwardToast.vue');
        page.props = { auth: { user: { id: 7 } }, newBadges: [{ slug: 'streak-3', name: 'Постоянство', description: '' }, { slug: 'game-first-lap', name: 'Първа обиколка', description: '' }] };
        const notice = mount(toast, {}, inSite);
        buttonsIn(notice).find((button) => button.props['aria-label'] === 'Затвори известието').props.onClick();
        assert.deepEqual(visits.splice(0).map(([url, data]) => [url, data]), [['/badges.seen', { slugs: ['streak-3', 'game-first-lap'] }]]);
        // Closed, it stays in the page with what was won meanwhile, over the lobby's lowest buttons.
        assert.match(notice.props.class, /(?:^|\s)invisible(?:\s|$)/, 'an unseen notice catches no taps');

        const layerOf = (source, pattern) => Number(source.match(pattern)[1]);
        const header = layerOf(files.get('Layouts/PublicLayout.vue'), /<header class="sticky top-0 z-(\d+) /);
        const layer = Number(notice.props.class.match(/(?:^|\s)z-\[(\d+)\](?:\s|$)/)?.[1]);
        const game = files.get('Pages/Game/Index.vue');
        const stages = [/'forced-landscape z-(\d+)'/, /'fixed inset-0 z-(\d+) h-\[100dvh\] w-full'/, /\.game-stage-immersive \{[^}]*z-index: (\d+);/].map((pattern) => layerOf(game, pattern));
        assert.ok(header < layer && stages.every((stage) => layer < stage), `${header} < ${layer} < ${stages}`);
    });

    await check('the Google button: the server draws it for everybody; in a browser inside another app words take its place, and nothing moves', async () => {
        const name = await compileSite('Components/GoogleButton.vue');
        const words = /Google не пуска вход от браузъра вътре в Instagram, Facebook и други приложения\. Продължи с имейл или отвори страницата в Chrome или Safari\./;
        const drawn = await render(name, {}, inSite);
        assert.match(drawn, /<a href="\/google\.redirect" class="[^"]*">/);
        assert.doesNotMatch(drawn, words);
        assert.doesNotMatch(drawn, /invisible/);
        const shapeOf = (element) => all(element).filter((entry) => !entry.type.startsWith('#')).map((entry) => entry.type);
        const seenIn = async (userAgent) => {
            globalThis.window = { navigator: { userAgent } };
            const button = mount(name, {}, inSite);
            const before = shapeOf(button);
            await nextTick();
            const link = all(button).find((element) => element.props.href === '/google.redirect');
            const note = button.children.find((element) => element.props.role === 'note');
            assert.deepEqual(shapeOf(button).filter((_, i) => note === undefined || i !== 1), before, 'the button and its small print stay in the page');

            return { hidden: /\binvisible\b/.test(link.props.class), says: note === undefined ? null : textOf(note).trim(), out: note === undefined || /\babsolute\b/.test(note.props.class) };
        };
        try {
            for (const app of ['Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/23B85 Instagram 400.0.0 (iPhone17,1; iOS 19_1; bg_BG)',
                'Mozilla/5.0 (Linux; Android 16; Pixel 10 Build/BP4A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/530.0.0;]']) {
                const seen = await seenIn(app);
                assert.match(seen.says, words);
                assert.deepEqual([seen.hidden, seen.out], [true, true], 'out of reach, and the words lie over its place');
            }
            for (const browser of ['Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1',
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', undefined]) {
                assert.deepEqual(await seenIn(browser), { hidden: false, says: null, out: true });
            }
        } finally {
            delete globalThis.window;
        }
    });
} finally {
    delete globalThis.siteStandIns;
    delete globalThis.route;
    rmSync(dir, { recursive: true, force: true });
}

console.log(`Lobby components: ${checks} checks passed.`);
