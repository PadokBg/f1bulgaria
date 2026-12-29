/**
 * Step 7 W7.7 (HUD): what the /game page says over the running car, and where: „СПИРАЙ“, the driver's speed on a phone, the track limits, the split, the
 * radio and GameDriveNotes.vue.
 *
 * - The page's own block (.hud-signals of Index.vue) is compiled and mounted on Vue's renderer with plain objects as the host (drive-notes-selftest's
 *   method) and a stub page: one pill holds a phone's speed and „СПИРАЙ“, a desktop has one column with „СПИРАЙ“ at its head.
 * - The places of a phone, from the page's styles, against camera.js's own view of a flat road: the pill and the line end above the horizon on real screens
 *   (a 360 px Android, a phone held in an iPhone's Safari under its bar, a browser turned by the page), in the cockpit and in the chase view.
 *
 * CPU only: no browser, no build.
 *
 *   node scripts/game/hud-signals-selftest.mjs [another Index.vue]
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CHASE_TUNING, chaseVerticalFov, onboardVerticalFov } from '../../resources/js/game/camera.js';
import { defaultOnboardStyle } from '../../resources/js/game/onboardStyle.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pageSource = readFileSync(process.argv[2] ?? join(root, 'resources/js/Pages/Game/Index.vue'), 'utf8');
const { parse } = await import('vue/compiler-sfc');
const { createRenderer, nextTick, reactive, toRefs } = await import('vue');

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

// ── The block, mounted ───────────────────────────────────────────────────
const { descriptor } = parse(pageSource, { filename: 'Index.vue' });
const ELEMENT = 1;
function* elements(node) {
    if (node.type === ELEMENT) {
        yield node;
    }
    for (const child of node.children ?? []) {
        yield* elements(child);
    }
}
const classOf = (node) => node.props.find((prop) => prop.type === 6 && prop.name === 'class')?.value.content.split(' ') ?? [];
const blocks = [...elements(descriptor.template.ast)].filter((node) => classOf(node).includes('hud-signals'));

const host = (type, text = '') => ({ type, text, style: {}, props: {}, children: [], parent: null });
const renderer = createRenderer({
    createElement: (type) => host(type),
    createText: (text) => host('#text', text),
    createComment: () => host('#comment'),
    setText: (target, text) => {
        target.text = text;
    },
    setElementText: (target, text) => {
        target.children = [host('#text', text)];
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
const words = (target) => textOf(target).replace(/\s+/g, ' ').trim();
const all = (target, name) => [
    ...(String(target.props.class ?? '').split(' ').includes(name) ? [target] : []),
    ...target.children.flatMap((child) => all(child, name)),
];

const SPLIT = { label: 'С1', time: '0:28.4', targetLabel: 'Сребро', targetTime: '0:28.9', delta: '−0.5', ahead: true };
/** The block on a stub page: a phone or a desktop, the camera, and what the game says. */
function mount(over = {}) {
    const state = reactive({
        beyondLimitsShown: false, brakeCueShown: false, capture: null, cockpitView: false, isMobile: false, launchLights: null, lazyPartsWanted: true, preStart: false,
        raceMessages: [], slipHot: false, splitChipShown: null, telemetry: { speed: 291, speedForward: 287 }, ...over,
    });
    const target = host('#root');
    const warnings = [];
    const app = renderer.createApp({
        template: blocks[0].loc.source,
        components: { GameDriveNotes: { render: () => null, name: 'GameDriveNotes' } },
        setup: () => toRefs(state),
    });
    app.config.warnHandler = (message) => warnings.push(message);
    app.mount(target);
    assert.deepEqual(warnings, [], 'mounts without a Vue warning: the stub page has every name the block reads');
    return {
        state,
        target,
        pill: () => all(target, 'hud-pill')[0],
        pills: () => all(target, 'hud-pill').length, // a number for the asserts: a failed one on a node would print Vue's whole tree
        line: () => all(target, 'hud-line')[0],
        chips: () => all(target, 'hud-chip').map(words),
    };
}

await check('one block holds every signal, inside the HUD’s cell', () => {
    assert.equal(blocks.length, 1);
    const cells = [...elements(descriptor.template.ast)].filter((node) => node.tag === 'HudCell');
    assert.ok(cells.some((cell) => [...elements(cell)].includes(blocks[0])), 'the speed is telemetry: thirty renders a second stay in the cell');
    const outside = descriptor.template.content.replace(blocks[0].loc.source, '').replace(/<!--.*?-->/gs, '');
    for (const text of ['>СПИРАЙ<', 'raceMessages', 'splitChipShown', 'beyondLimitsShown', '<GameDriveNotes']) {
        assert.ok(!outside.includes(text), `${text} has no second place`);
    }
});

await check('a phone in the cockpit: the speed always, upright, and „СПИРАЙ“ beside it in the same pill', async () => {
    const page = mount({ isMobile: true, cockpitView: true });
    const parts = () => page.pill().children.filter((child) => child.type === 'span').map(words);
    assert.deepEqual(parts(), ['287', 'км/ч'], 'the wheel’s own number: |vForward|');
    page.state.brakeCueShown = true;
    await nextTick();
    assert.equal(page.pills(), 1);
    assert.deepEqual(parts(), ['287', 'СПИРАЙ']);
    assert.match(page.pill().props.class, /bg-\[#e10600\]/);
    page.state.brakeCueShown = false;
    page.state.launchLights = 3;
    await nextTick();
    assert.equal(page.pills(), 0, 'under the start lights the car stands');
});

await check('a phone in the chase view: „СПИРАЙ“ alone (the panel has the speed); nothing without it', async () => {
    const page = mount({ isMobile: true });
    assert.equal(page.pills(), 0);
    page.state.brakeCueShown = true;
    await nextTick();
    assert.equal(words(page.pill()), 'СПИРАЙ');
});

await check('a desktop, both views: „СПИРАЙ“ at the head of the column, then the limits, the split, the radio, the notes', async () => {
    for (const cockpitView of [false, true]) {
        const page = mount({ cockpitView, brakeCueShown: true, beyondLimitsShown: true, splitChipShown: SPLIT, raceMessages: [{ key: 1, text: 'Последна обиколка!' }, { key: 2, text: 'Фолиата на визьора свършиха', radio: false }] });
        assert.equal(words(page.pill()), 'СПИРАЙ', 'no speed: the wheel or the panel has it');
        assert.match(page.pill().props.class, /\bbrake-cue\b/);
        const column = page.target.children.find((child) => child.type === 'div');
        assert.ok(column.children.find((child) => child.type === 'div') === page.pill(), '„СПИРАЙ“ is the first');
        assert.deepEqual(page.chips(), ['Извън пистата — върни се', 'С1 0:28.4 · Сребро 0:28.9 (−0.5)', 'РадиоПоследна обиколка!', 'Фолиата на визьора свършиха']);
        assert.match(column.props.class, /\btop-\[7\.5rem\]/);
        page.state.launchLights = 2;
        await nextTick();
        assert.match(column.props.class, /\btop-44\b/, 'under the start lights while they are lit');
        page.state.capture = { format: 'story' };
        await nextTick();
        assert.equal(column.style.display, 'none', 'nothing over an ad’s frame');
    }
});

await check('readers: the page’s one live region of the radio stays, inside what is hidden from them, and the notes stand outside it', () => {
    const page = mount({ isMobile: true, brakeCueShown: true, raceMessages: [{ key: 1, text: 'Последна обиколка!' }] });
    assert.equal(page.pill().props['aria-hidden'], 'true');
    assert.equal(page.line().props['aria-hidden'], 'true');
    assert.equal(page.line().children.filter((child) => child.props.role === 'status' && child.props['aria-live'] === 'polite').length, 1);
    const block = blocks[0];
    const line = [...elements(block)].find((node) => classOf(node).includes('hud-line'));
    const notes = [...elements(block)].find((node) => node.tag === 'GameDriveNotes');
    assert.ok(notes && ![...elements(line)].includes(notes) && !block.props.some((prop) => prop.name === 'aria-hidden'));
});

// ── The places on a phone ────────────────────────────────────────────────
const REM = 16;
const styles = descriptor.styles.filter((style) => !style.scoped).map((style) => style.content.replace(/\/\*.*?\*\//gs, '')).join('\n');
const [plain, short] = (() => {
    const at = styles.indexOf('@media (orientation: landscape) and (max-height: 350px)');
    assert.ok(at > 0, 'the rule for an iPhone’s Safari');
    return [styles.slice(0, at), styles.slice(at)];
})();
/** The declarations of a rule whose selector list holds `selector` (on a phone's stage), the later rules over the earlier. */
function rule(css, selector, stage = '.game-stage-mobile ') {
    const found = {};
    for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (selectors.split(',').some((entry) => entry.trim() === stage + selector)) {
            Object.assign(found, Object.fromEntries(body.split(';').map((entry) => entry.split(/:(.*)/s).map((part) => part.trim())).filter(([name]) => name)));
        }
    }
    return found;
}
const px = (value) => {
    assert.match(value ?? '', /^[\d.]+rem$/, `a length in rem, not ${value}`);
    return parseFloat(value) * REM;
};
const CHASE_LINE = '.hud-signals:not(.hud-onboard) .hud-line';
const pillBottom = px(rule(plain, '.hud-pill').top) + 26; // the speed's 24 px and py-px
const line = rule(plain, '.hud-line');
const lineBottom = (top) => px(top) + px(line['max-height']);
/** How far down a level camera pitched `pitch` rad sees the horizon, px. */
const horizon = (height, fovV, pitch) => (height / 2) * (1 - Math.tan(pitch) / Math.tan((fovV * Math.PI) / 360));
const cockpitHorizon = (width, height, fovH) => horizon(height, onboardVerticalFov(fovH, width / height), CHASE_TUNING.onboardPitch);
const chaseHorizon = (width, height) => horizon(height, chaseVerticalFov(CHASE_TUNING.fovHIdle, width / height),
    Math.atan2(CHASE_TUNING.height - CHASE_TUNING.lookHeight, CHASE_TUNING.distance + CHASE_TUNING.lookAhead));
const PHONES = [[640, 360], [667, 375], [780, 360], [800, 360], [844, 390], [915, 412], [664, 390]];
const UNDER_A_BAR = [[667, 331], [750, 340]]; // an iPhone's Safari held sideways

await check('a phone’s cockpit: the pill and the line end above the horizon, on every screen', () => {
    assert.equal(defaultOnboardStyle(true, false), 'pilot', 'the field of view a phone starts with');
    for (const [width, height] of [...PHONES, ...UNDER_A_BAR]) {
        const at = cockpitHorizon(width, height, CHASE_TUNING.onboardFovPilot);
        assert.ok(lineBottom(line.top) < at, `${width}×${height}: the line ends at ${lineBottom(line.top)} px, the horizon is at ${at.toFixed(1)}`);
        // The narrower the field of view, the higher the horizon: the pill clears it at the slider's end too.
        const highest = cockpitHorizon(width, height, CHASE_TUNING.onboardFovMin);
        assert.ok(pillBottom < highest - 10, `${width}×${height}: the pill ends at ${pillBottom} px, the horizon at ${CHASE_TUNING.onboardFovMin}° is at ${highest.toFixed(1)}`);
    }
});

await check('a phone’s chase view: the same, and under a browser’s bar the line leaves the middle', () => {
    const chase = { ...line, ...rule(plain, CHASE_LINE) };
    for (const [width, height] of PHONES) {
        const at = chaseHorizon(width, height);
        assert.ok(lineBottom(chase.top) < at, `${width}×${height}: the line ends at ${lineBottom(chase.top)} px, the horizon is at ${at.toFixed(1)}`);
    }
    const under = { ...chase, ...rule(short, CHASE_LINE) };
    assert.ok(px(under.top) >= 76 + 86.5, 'below the speed panel, which ends at 162.5 px');
    assert.equal(under.left, 'auto');
    assert.match(under.right, /^max\(0\.75rem, var\(--safe-right\)\)$/);
});

await check('the pill stands beside the minimap, never on it, and one line shows at a time', () => {
    const map = Number(pageSource.match(/const minimapCss = computed\(\(\) => \(isMobile\.value \? (\d+) : \d+\)\);/)?.[1]);
    const left = rule(plain, '.hud-pill').left.match(/^calc\(50% \+ ([\d.]+rem)\)$/)?.[1];
    assert.ok(px(left) >= map / 2 + 4, `${left} from the middle, half the map is ${map / 2} px`);
    assert.ok(px(line.top) >= pillBottom, 'the line is under the pill');
    assert.ok(px(rule(plain, CHASE_LINE).top) >= 12 + map + 10, 'and in the chase view under the map with its credit');
    assert.equal(line.overflow, 'hidden');
    const chip = rule(plain, '.hud-chip');
    assert.equal(px(chip['line-height']) + px(chip['padding-top']) + px(chip['padding-bottom']) + 2, px(line['max-height']), 'a chip fills the line, so the next one is cut');
    assert.equal(rule(plain, ".hud-line > [role='status'] > :not(:last-child)").display, 'none', 'of the radio the newest shows');
});

await check('a desktop: one line under „СПИРАЙ“ too (a second one would reach a laptop’s road)', () => {
    const page = mount({ brakeCueShown: true, beyondLimitsShown: true, splitChipShown: SPLIT, raceMessages: [{ key: 1, text: 'П3!' }, { key: 2, text: 'Последна обиколка!' }] });
    const siblings = page.pill().parent.children;
    assert.ok(siblings.indexOf(page.pill()) < siblings.indexOf(page.line()), 'the line stands beside the pill in the tree, after it');
    assert.deepEqual(page.line().children.filter((child) => all(child, 'hud-chip')[0] === child).map(words), ['Извън пистата — върни се', 'С1 0:28.4 · Сребро 0:28.9 (−0.5)'], 'the solo’s two are its own children');
    assert.equal(rule(plain, ".hud-pill ~ .hud-line > [role='status'] > :not(:last-child)", '').display, 'none', 'of the radio the newest');
    assert.equal(rule(plain, '.hud-pill ~ .hud-line > .hud-chip ~ .hud-chip', '').display, 'none', 'the limits before the split');
});

await check('the lite-mode offer stands over the brake, never on it', () => {
    const brake = pageSource.match(/\.mobile-pedal-button \{\s*height: (clamp\([^;]+\));/)?.[1];
    assert.ok(brake, 'the pedal’s height');
    assert.equal(rule(plain, '.hud-offer').bottom, `calc(max(0.75rem, var(--safe-bottom)) + ${brake} + 0.75rem)`, 'the controls’ own bottom inset, the brake, a gap');
});

console.log(`HUD signals: ${checks} checks passed.`);
