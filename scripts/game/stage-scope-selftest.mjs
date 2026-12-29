/**
 * Step 7 W5.6 (PAGE): who renders on a HUD tick. Game sends a new telemetry object thirty times a second; before W5.6 each
 * one rendered PublicLayout with its header, its footer and the whole /game page.
 *
 * - On Vue's own renderer with plain objects as the host (lobby-components-selftest's method), a page of the same shape:
 *   GameStage.vue in the layout's slot, the same component around the HUD's parts. Thirty ticks render the one part that
 *   reads the telemetry, thirty times, and nothing else. The stage's elements stay the page's: its template refs and its
 *   scoped style's attribute. A tick compares only the part's dynamic nodes (Vue's block tree), not the whole part.
 * - Index.vue itself: the telemetry is a shallowRef nobody writes into; one <GameStage v-else> holds the stage; and no
 *   render-time expression outside a HudCell reads the telemetry, itself or through a computed or a function, but two
 *   that give the same answer for many ticks (Vue then renders nothing).
 *
 * CPU only: no browser, no build.
 *
 * Usage: node scripts/game/stage-scope-selftest.mjs [another Index.vue]
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const stageSource = readFileSync(join(root, 'resources/js/Components/Game/GameStage.vue'), 'utf8');
const pageSource = readFileSync(process.argv[2] ?? join(root, 'resources/js/Pages/Game/Index.vue'), 'utf8');

/**
 * Read outside the HUD's cells on purpose: a boolean (the hint is drawn in the 3-2-1) and a text (the toggle's hint).
 * They change a few times a lap at most, and a computed whose value stays the same wakes nobody.
 */
const QUIET = ['flickerSafeHint', 'recoverHintInOverlay'];
const TICKS = 30;

const require = createRequire(import.meta.url);
const { babelParse, compileScript, parse, walkIdentifiers } = await import('vue/compiler-sfc');
const { createRenderer, h, nextTick, reactive, shallowRef } = await import('vue');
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

const dir = mkdtempSync(join(tmpdir(), 'stage-scope-'));

/** An SFC compiled as the client build compiles it (the render function inlined in setup), as a component. */
async function component(name, source) {
    const { descriptor, errors } = parse(source, { filename: `${name}.vue` });
    assert.deepEqual(errors, [], `${name}.vue parses`);
    const code = compileScript(descriptor, { id: name, inlineTemplate: true }).content
        .replace(/from ['"]vue['"]/g, `from '${vueUrl}'`)
        .replace(/from ['"]\.\/(\w+)\.vue['"]/g, (_, child) => `from '${pathToFileURL(join(dir, `${child}.mjs`)).href}'`);
    writeFileSync(join(dir, `${name}.mjs`), code);
    return (await import(pathToFileURL(join(dir, `${name}.mjs`)).href)).default;
}

/** The page's shape. `count(part)` runs in the part's own render. */
const LAYOUT = `<script setup>
defineProps({ count: { type: Function, required: true } });
</script>
<template><header>{{ count('layout') }}</header><main><slot /></main><footer>Падок</footer></template>`;
const PAGE = `<script setup>
import { shallowRef } from 'vue';
import Layout from './Layout.vue';
import GameStage from './GameStage.vue';
import HudCell from './GameStage.vue';
const props = defineProps({ count: { type: Function, required: true }, telemetry: { type: Object, required: true }, state: { type: Object, required: true } });
// Shallow: a plain object would be wrapped; an element never is.
const gameStage = shallowRef(null);
defineExpose({ gameStage });
</script>
<template>
    <Layout :count="count">
        <p>{{ count('page') }}</p>
        <section v-if="state.lobby">lobby</section>
        <GameStage v-else>
            <div ref="gameStage" class="stage">
                <p>{{ count('stage') }} {{ state.text }}</p>
                <HudCell>
                    <div class="timing"><span>км/ч</span><b>{{ count('hud') }}{{ telemetry.value.speed }}</b><span>предавка</span></div>
                </HudCell>
                <HudCell><i v-if="state.shown">{{ count('other') }}</i></HudCell>
            </div>
        </GameStage>
    </Layout>
</template>`;

/** Mounts the shape on plain objects. */
function mount(page, props) {
    const node = (type, text = '') => ({ type, text, children: [], parent: null, scopes: [] });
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
        patchProp() {},
        setScopeId: (element, id) => element.scopes.push(id),
        parentNode: (target) => target.parent,
        nextSibling: (target) => target.parent?.children[target.parent.children.indexOf(target) + 1] ?? null,
    });
    const host = node('#root');
    const warnings = [];
    const app = renderer.createApp({ render: () => h(page, props) });
    app.config.warnHandler = (message) => warnings.push(message);
    const instance = app.mount(host).$.subTree.component;
    assert.deepEqual(warnings, [], 'mounts without a Vue warning');
    return { app, host, instance };
}

const textOf = (node) => node.text + node.children.map(textOf).join('');
const elements = (node, type) => [...(node.type === type ? [node] : []), ...node.children.flatMap((child) => elements(child, type))];

/** Every mounted instance of `type` under a vnode, in order. */
function instancesOf(type, vnode) {
    if (!vnode || typeof vnode !== 'object') {
        return [];
    }
    const own = vnode.component && vnode.type === type ? [vnode.component] : [];
    const inside = vnode.component ? instancesOf(type, vnode.component.subTree) : Array.isArray(vnode.children) ? vnode.children.flatMap((child) => instancesOf(type, child)) : [];
    return [...own, ...inside];
}

try {
    const GameStage = await component('GameStage', stageSource);
    await component('Layout', LAYOUT);
    const Page = await component('Page', PAGE);
    Page.__scopeId = 'data-v-page';

    const renders = {};
    const count = (part) => {
        renders[part] = (renders[part] ?? 0) + 1;
        return '';
    };
    const during = async (work) => {
        const before = { ...renders };
        await work();
        return Object.fromEntries(Object.keys(renders).map((part) => [part, renders[part] - (before[part] ?? 0)]).filter(([, times]) => times > 0));
    };
    const telemetry = shallowRef({ speed: 0 });
    const state = reactive({ lobby: true, text: 'а', shown: true });
    // The ref itself is passed on (a render reads `.value`), as the page's script holds it.
    const { app, host, instance } = mount(Page, { count, telemetry: { get value() { return telemetry.value; } }, state });

    await check('the lobby gives way to the stage, inside the same layout', async () => {
        assert.ok(textOf(host).includes('lobby'));
        state.lobby = false;
        await nextTick();
        assert.ok(!textOf(host).includes('lobby') && textOf(host).includes('км/ч'));
        assert.equal(instancesOf(GameStage, instance.vnode).length, 3, 'the stage’s scope and two cells');
    });

    await check(`${TICKS} telemetry objects render the part that reads them ${TICKS} times, and nothing else`, async () => {
        const rendered = await during(async () => {
            for (let speed = 1; speed <= TICKS; speed++) {
                telemetry.value = { speed };
                await nextTick();
                assert.equal(textOf(elements(host, 'b')[0]), String(speed), 'each tick is on screen');
            }
        });
        assert.deepEqual(rendered, { hud: TICKS });
    });

    await check('a change the stage reads renders the stage, never the layout or the page’s slot; a cell’s own change only the cell', async () => {
        assert.deepEqual(await during(async () => {
            state.text = 'б';
            await nextTick();
        }), { stage: 1 });
        state.shown = false;
        await nextTick();
        assert.deepEqual(await during(async () => {
            state.shown = true;
            await nextTick();
        }), { other: 1 });
    });

    await check('a tick compares the cell’s dynamic nodes only: the slot is a block of Vue’s tree', () => {
        const [stage, cell] = instancesOf(GameStage, instance.vnode);
        assert.equal(cell.subTree.dynamicChildren?.length, 1, 'of three spans, the one with a binding');
        assert.ok(Array.isArray(stage.subTree.dynamicChildren), 'the stage too');
    });

    await check('the stage’s elements are the page’s: its template ref and its scoped style reach them', () => {
        const [stage] = elements(host, 'main')[0].children.filter((child) => child.type === 'div');
        assert.ok(stage !== undefined && instance.exposed.gameStage.value === stage, 'the page’s ref holds the stage’s element');
        assert.deepEqual(stage.scopes, ['data-v-page']);
        assert.deepEqual(elements(host, 'b')[0].scopes, ['data-v-page'], 'inside a cell as well');
    });

    await check('back to the lobby: the stage goes with its cells, and a late tick renders nothing', async () => {
        state.lobby = true;
        await nextTick();
        assert.equal(instance.exposed.gameStage.value, null);
        assert.equal(instancesOf(GameStage, instance.vnode).length, 0);
        assert.deepEqual(await during(async () => {
            telemetry.value = { speed: 99 };
            await nextTick();
        }), {});
        app.unmount();
    });
} finally {
    rmSync(dir, { recursive: true, force: true });
}

// ── The page ─────────────────────────────────────────────────────────────

const { descriptor } = parse(pageSource, { filename: 'Index.vue' });
const script = descriptor.scriptSetup.content;
/** vue/compiler-core NodeTypes: the ones a template's render-time expressions sit in. */
const ELEMENT = 1;
const INTERPOLATION = 5;
const DIRECTIVE = 7;

const identifiersOf = (ast) => {
    const names = new Set();
    walkIdentifiers(ast, (node) => names.add(node.name));
    return names;
};

/** What each top-level const and function of the page's script refers to. */
const references = new Map();
for (const node of babelParse(script, { sourceType: 'module' }).program.body) {
    const declared = node.type === 'VariableDeclaration' ? node.declarations.filter((entry) => entry.id.type === 'Identifier' && entry.init).map((entry) => [entry.id.name, entry.init])
        : node.type === 'FunctionDeclaration' ? [[node.id.name, node]] : [];
    for (const [name, init] of declared) {
        references.set(name, identifiersOf(init));
    }
}
/** The names through which reading `telemetry` is one or more steps away. */
const readers = new Set(['telemetry']);
for (let grew = true; grew;) {
    grew = false;
    for (const [name, names] of references) {
        if (!readers.has(name) && [...names].some((entry) => readers.has(entry))) {
            readers.add(name);
            grew = true;
        }
    }
}

/** Every render-time expression under a template node (event handlers run on their event, not in a render). */
function* expressions(node, cell = false) {
    const inside = cell || (node.type === ELEMENT && node.tag === 'HudCell');
    const line = node.loc?.start.line;
    if (node.type === INTERPOLATION) {
        yield { source: node.content.content, cell: inside, line };
    }
    for (const prop of node.type === ELEMENT ? node.props : []) {
        if (prop.type === DIRECTIVE && prop.name !== 'on') {
            const source = prop.name === 'for' ? prop.forParseResult.source.content : prop.exp?.content;
            if (source) {
                yield { source, cell: inside, line: prop.loc.start.line };
            }
        }
    }
    for (const child of node.children ?? []) {
        yield* expressions(child, inside);
    }
}
const telemetryReads = (node) => [...expressions(node)].map((entry) => ({
    ...entry, names: [...identifiersOf(babelParse(`(${entry.source})`, { sourceType: 'module' }))].filter((name) => readers.has(name)),
})).filter((entry) => entry.names.length > 0);
const layout = descriptor.template.ast.children.find((node) => node.tag === 'PublicLayout');
const stages = layout.children.filter((node) => node.tag === 'GameStage');

await check('Index.vue: a shallow telemetry nobody writes into, and one <GameStage v-else> around the stage', () => {
    assert.match(script, /^const telemetry = shallowRef\(emptyTelemetry\(\)\);$/m);
    assert.doesNotMatch(script, /\btelemetry\.value\.[\w.]+\s*(?:=[^=]|\+\+|--|[-+*/]=)/, 'a write into the object would not show');
    assert.equal(stages.length, 1);
    assert.ok(stages[0].props.some((prop) => prop.name === 'else'));
    assert.equal(stages[0].children.filter((node) => node.type === ELEMENT).length, 1, 'one root: the stage');
    assert.ok(stages[0].children.find((node) => node.type === ELEMENT).props.some((prop) => prop.name === 'ref' && prop.value.content === 'gameStage'));
});

await check('Index.vue: the reader finds the computeds and functions between the telemetry and the template', () => {
    for (const name of ['sectorCells', 'sectorBarClass', 'frictionDot', 'replayClock', 'visorStyle', 'brakeCueShown', 'composerOff', ...QUIET]) {
        assert.ok(readers.has(name), `${name} reads the telemetry`);
    }
    for (const name of ['settings', 'replaying', 'cockpitView', 'coachHint', 'driveNotes']) {
        assert.ok(!readers.has(name), `${name} does not`);
    }
});

await check('Index.vue: outside the HUD’s cells the stage reads only the quiet ones, and the rest of the page nothing', () => {
    const where = (reads) => reads.map((entry) => `l.${entry.line} ${entry.names.join(', ')}: ${entry.source.slice(0, 80)}`).join('\n');
    const loud = telemetryReads(stages[0]).filter((entry) => !entry.cell && entry.names.some((name) => !QUIET.includes(name)));
    assert.deepEqual(loud, [], `wrap in a HudCell what reads the telemetry:\n${where(loud)}`);
    const quiet = new Set(telemetryReads(stages[0]).filter((entry) => !entry.cell).flatMap((entry) => entry.names));
    assert.deepEqual([...quiet].sort(), QUIET, 'the list above is complete');
    const outside = layout.children.filter((node) => node !== stages[0]).flatMap(telemetryReads);
    assert.deepEqual(outside, [], `renders PublicLayout’s slot thirty times a second:\n${where(outside)}`);
    assert.ok(telemetryReads(stages[0]).filter((entry) => entry.cell).length > 40, 'and the cells hold the HUD');
});

console.log(`Stage scope: ${checks} checks passed.`);
