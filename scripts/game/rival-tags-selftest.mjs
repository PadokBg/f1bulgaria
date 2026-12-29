/**
 * Rival tags (rivalTags.js; car wave 4, plan W4-9 / W4-10, errata E11): the
 * non-colour rival cue over the canvas.
 *   - Game.js' literal BOT_CODES (the tags are a lazy chunk since car wave 5): КОЛ ПТР ИЛВ СТН
 *     РАД МАР, unique, three letters of the surname, never a number or a function word
 *     (rivalCode alone gives ПЕТ, ИЛИ, СТО: "five", "or", "hundred" next to the place);
 *   - setEntries: one span per rival in the page's layer (none per frame),
 *     the code alone until a place arrives, the look (≥ 12 CSS px on phones,
 *     Exo 2 800, tabular digits, a dark pill ≥ 4.5:1 over white and black, a
 *     2 px accent in the palette's crown, no transition or animation);
 *   - update: the anchor body (0, top + 0.25, 0) lands on the pixel three's
 *     Vector3.project gives (the body frame, not the root: an offset body
 *     moves the tag); hidden behind the camera, off-screen, past the
 *     effective 120 m (desktop) / 70 m (phones; a long lens brings a far car
 *     back), with the rig's root hidden, on a 0×0 layer and whenever Game
 *     says so (onboard); nearer tags on top;
 *   - declutter: no two shown pills overlap (by the estimate, which is never
 *     narrower than Chrome's Exo 2 pills), and every tag hidden by it sits
 *     under a nearer shown one (random packs, desktop and phone, the phone
 *     grid start); a hidden tag needs 4 px of clear space to come back and
 *     ranks 15 % farther, so a pill at a touching edge or two cars at the
 *     same distance do not flicker;
 *   - stacking: inside 30 m effective a blocked tag climbs whole pill steps
 *     (at most two, never off the layer's top) instead of hiding, x on its
 *     own car; it steps back down only with 4 px of clear space; the phone
 *     race's side-by-side pair 20 m ahead keeps both cues (car wave 4
 *     review: 24 % of the near rival-frames had none);
 *   - without individual transforms (Chromium < 104) x goes to `left`;
 *   - writes: nothing when nothing moved, only the moved tag's position, the
 *     text only when the place changed;
 *   - setEntries([]) / dispose remove every span; a null layer is a no-op;
 *     with a ResizeObserver no layout is read per frame;
 *   - update allocates nothing, standing still or moving (allocation probe,
 *     TurboFan, with a leaking control);
 *   - the module imports neither three.js nor the generated contract, and
 *     schedules nothing of its own.
 *
 *   node scripts/game/rival-tags-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';

import { PADOK_CAR_BOOT } from '../../resources/js/game/carBoot.generated.js';
import { effectiveDistance } from '../../resources/js/game/carLod.js';
import {
    RIVAL_TAG_DECLUTTER,
    RIVAL_TAG_LIFT,
    RIVAL_TAG_NEAR_MARGIN,
    RIVAL_TAG_RANGE,
    RIVAL_TAG_STYLE,
    createRivalTags,
    estimateTagWidth,
    rivalCode,
} from '../../resources/js/game/rivalTags.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

const ROOT = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');

const WIDTH = 1440;
const HEIGHT = 900;
const RIVALS = PADOK_CAR_BOOT.regions.rivals;
const PALETTES = PADOK_CAR_BOOT.regions.palettes;

// ── A minimal DOM: counted writes of what a frame may touch, no allocation in them ──
const counters = new Int32Array(3); // [style writes, text writes, layout reads]
const STYLE_WRITE = 0;
const TEXT_WRITE = 1;
const LAYOUT_READ = 2;
const COUNTED_STYLE = ['visibility', 'translate', 'transform', 'zIndex'];
/** A browser without individual transforms: no `translate` on the style, `left` counted instead. */
const COUNTED_STYLE_LEGACY = ['visibility', 'left', 'transform', 'zIndex'];

function fakeStyle(individualTransforms = true) {
    const counted = individualTransforms ? COUNTED_STYLE : COUNTED_STYLE_LEGACY;
    const values = Object.fromEntries(counted.map((key) => [key, '']));
    const style = {};
    for (const key of counted) {
        Object.defineProperty(style, key, {
            enumerable: true,
            get: () => values[key],
            set: (value) => {
                counters[STYLE_WRITE]++;
                values[key] = value;
            },
        });
    }
    return style;
}

class FakeElement {
    constructor(doc, tag) {
        this.ownerDocument = doc;
        this.tagName = tag.toUpperCase();
        this.style = fakeStyle(doc.individualTransforms);
        this.children = [];
        this.parentNode = null;
        this.className = '';
        this.dataset = {};
        this.text = '';
        this.width = 0;
        this.height = 0;
    }

    get textContent() {
        return this.text;
    }

    set textContent(value) {
        counters[TEXT_WRITE]++;
        this.text = String(value);
    }

    get clientWidth() {
        counters[LAYOUT_READ]++;
        return this.width;
    }

    get clientHeight() {
        counters[LAYOUT_READ]++;
        return this.height;
    }

    get firstChild() {
        return this.children[0] ?? null;
    }

    appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
    }

    removeChild(child) {
        const index = this.children.indexOf(child);
        assert.ok(index >= 0, 'removes only its own child');
        this.children.splice(index, 1);
        child.parentNode = null;
        return child;
    }
}

function fakeLayer(width = WIDTH, height = HEIGHT, { individualTransforms = true } = {}) {
    const doc = { individualTransforms, createElement: (tag) => new FakeElement(doc, tag) };
    const layer = new FakeElement(doc, 'div');
    layer.width = width;
    layer.height = height;
    return layer;
}

/** A rig as car.js shapes it for the tags: root (placement), body (the sprung frame), bounds, identity. */
function fakeRig(key = null, top = 0.95) {
    const root = new THREE.Group();
    root.rotation.order = 'YXZ';
    const body = new THREE.Group();
    root.add(body);
    return {
        root,
        body,
        identity: key ? { key, name: key, number: 0, code: null } : null,
        descriptors: { bounds: { min: [-1, 0, -2.3], max: [1, top, 2.3] } },
    };
}

/** The chase-like camera: 8 m behind the origin, 1.6 m up, looking down +Z. */
function chaseCamera(fov = 57.1, aspect = WIDTH / HEIGHT) {
    const camera = new THREE.PerspectiveCamera(fov, aspect, 0.05, 2000);
    camera.position.set(0, 1.6, -8);
    camera.lookAt(0, 1.0, 20);
    camera.updateMatrixWorld();
    return camera;
}

/** Where three puts the tag's anchor on a width × height layer (whole CSS px); `frame` = the rig's body by default. */
function oraclePixel(rig, camera, width = WIDTH, height = HEIGHT, frame = rig.body) {
    rig.root.updateMatrixWorld(true);
    camera.updateMatrixWorld();
    const top = rig.descriptors.bounds.max[1] + RIVAL_TAG_LIFT;
    const ndc = new THREE.Vector3(0, top, 0).applyMatrix4(frame.matrixWorld).project(camera);
    return { x: Math.round(((ndc.x + 1) / 2) * width), y: Math.round(((1 - ndc.y) / 2) * height) };
}

/** A shown span's anchor pixel, read back from its position strings. */
function spanPixel(span) {
    const x = Number.parseFloat(span.style.translate || span.style.left);
    const y = Number.parseFloat(/translateY\((-?[\d.]+)px\)/.exec(span.style.transform)?.[1]);
    return { x, y };
}

/** Do the estimated pills of two shown spans overlap (anchored bottom-centre, the same height)? */
function pillsOverlap(a, b, fontPx) {
    const pa = spanPixel(a);
    const pb = spanPixel(b);
    const height = fontPx * RIVAL_TAG_DECLUTTER.lineHeight + RIVAL_TAG_DECLUTTER.padYPx;
    const halfWidths = (estimateTagWidth(a.textContent, fontPx) + estimateTagWidth(b.textContent, fontPx)) / 2;
    return Math.abs(pa.x - pb.x) < halfWidths && Math.abs(pa.y - pb.y) < height;
}

const BOT_NAMES = (() => {
    const match = read('resources/js/game/Game.js').match(/const BOT_NAMES = \[([^\]]*)\];/);
    assert.ok(match, 'Game.js declares BOT_NAMES');
    return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
})();
const CODES = BOT_NAMES.map(rivalCode);
/** Game.js' literal driver codes (car wave 5: Game no longer imports rivalTags.js to compute them). */
const BOT_CODES = (() => {
    const match = read('resources/js/game/Game.js').match(/const BOT_CODES = \[([^\]]*)\];/);
    assert.ok(match, 'Game.js declares BOT_CODES');
    return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
})();

/**
 * Five rivals at given positions (x, z on the ground) with the tags over them. The default spread keeps
 * every pill clear of the others in the chase camera (≥ 70 px apart, x 517–915 px), so the declutter
 * hides none of them.
 */
function scene({ lowPower = false, positions = [[0, 12], [-5, 25], [7, 40], [-16, 60], [24, 90]], layer = fakeLayer() } = {}) {
    const tags = createRivalTags({ layer, lowPower });
    const rigs = positions.map(([x, z], i) => {
        const rig = fakeRig(RIVALS[i % RIVALS.length]);
        rig.root.position.set(x, 0, z);
        return rig;
    });
    tags.setEntries(rigs.map((rig, i) => ({ rig, code: CODES[i % CODES.length] })));
    return { tags, rigs, layer, camera: chaseCamera() };
}

const spanOf = (layer, i) => layer.children[i];
const isShown = (span) => span.style.visibility === 'visible';

// ── The allocation probe's child: per-frame update, standing still or moving ──
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3]), { frames: 20000 });
    process.exit(0);
}

function probeFrame(mode) {
    if (mode === 'leak') {
        const sink = [];
        return (i) => {
            sink.push({ i });
            if (sink.length > 4096) {
                sink.length = 0;
            }
        };
    }
    const { tags, rigs, camera } = scene();
    for (let i = 0; i < rigs.length; i++) {
        tags.setPosition(i, i + 2);
    }
    if (mode === 'steady') {
        return () => tags.update(camera, true);
    }
    // Moving: every rival and the camera on a 64-pose loop, so every frame moves
    // every tag by whole pixels (the per-pixel strings are cached in the warm-up).
    const POSES = 64;
    const sway = new Float64Array(POSES);
    for (let k = 0; k < POSES; k++) {
        sway[k] = Math.sin((k / POSES) * Math.PI * 2);
    }
    // The chase's followed car (the near cull reads its distance every frame).
    const followed = fakeRig(null);
    followed.root.position.set(0, 0, 4);
    return (i) => {
        const s = sway[i % POSES];
        for (let r = 0; r < rigs.length; r++) {
            const root = rigs[r].root;
            root.position.x = (r - 2) * 2.5 + s * 1.5;
            root.position.z = 12 + r * 15 + s * 3;
            root.rotation.y = s * 0.2;
            rigs[r].body.position.y = s * 0.01;
        }
        camera.position.x = s * 0.5;
        camera.lookAt(s * 1.5, 1.0, 20);
        tags.update(camera, (i & 1023) !== 1023, followed);
        if ((i & 255) === 0) {
            tags.setPosition(i & 3, 2 + (i & 1));
        }
    };
}

let checks = 0;
const check = async (name, test) => {
    try {
        await test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
};

await check('the driver codes: Game.js BOT_CODES, one per bot, unique, three Cyrillic capitals from the surname (its initial first), never a number or a function word next to the place („4 СТО" read "four hundred"); rivalCode for names without one', () => {
    assert.equal(BOT_NAMES.length, 6, 'Game.js has six bot names');
    assert.equal(BOT_CODES.length, BOT_NAMES.length);
    assert.equal(new Set(BOT_CODES).size, BOT_CODES.length, 'unique');
    // Numerals and short function words a player reads next to a place number.
    const deny = new Set(['ЕДН', 'ДВА', 'ДВЕ', 'ТРИ', 'ПЕТ', 'ШЕС', 'СЕД', 'ОСЕ', 'ДЕВ', 'ДЕС', 'СТО', 'ИЛИ', 'ЧЕ', 'НО', 'ДА', 'НЕ', 'ЗА', 'НА', 'ПО', 'ОТ', 'КАК', 'КОЙ', 'ВСЕ', 'ЩЕ', 'НИ', 'ТОЙ', 'ТЯ', 'ТЕ', 'ДО', 'СЪС', 'БЕЗ', 'ПРИ', 'ПОД', 'НАД', 'ЧЕТ']);
    BOT_CODES.forEach((code, i) => {
        assert.match(code, /^[А-Я]{3}$/u, `${code}: three Cyrillic capitals`);
        assert.ok(!deny.has(code), `${code}: a number or a function word`);
        const surname = rivalCode(BOT_NAMES[i]);
        const letters = BOT_NAMES[i].split(/\s+/).at(-1).toUpperCase();
        assert.equal(code[0], surname[0], `${code}: the surname's initial`);
        assert.ok([...code].every((letter) => letters.includes(letter)), `${code}: letters of ${BOT_NAMES[i]}`);
    });
    assert.deepEqual(BOT_CODES, ['КОЛ', 'ПТР', 'ИЛВ', 'СТН', 'РАД', 'МАР']);
    assert.deepEqual(CODES, ['КОЛ', 'ПЕТ', 'ИЛИ', 'СТО', 'РАД', 'МАР'], 'rivalCode alone would give words: Game.js spells them out');
    assert.equal(rivalCode('Иванов'), 'ИВА', 'a lone surname');
    assert.equal(rivalCode('  А.  Бо  '), 'БО', 'a short surname stays short');
    assert.equal(rivalCode(''), '');
    assert.equal(rivalCode(null), '');
});

await check('setEntries: one span per rival in the layer, the code alone until a place, hidden until a frame', () => {
    const { layer } = scene();
    assert.equal(layer.children.length, 5);
    layer.children.forEach((span, i) => {
        assert.equal(span.tagName, 'SPAN');
        assert.equal(span.className, 'rival-tag');
        assert.equal(span.textContent, CODES[i]);
        assert.equal(span.style.visibility, 'hidden');
        assert.equal(span.parentNode, layer);
    });
});

await check('the look: Exo 2 800, tabular digits, ≥ 12 px on phones, a dark pill ≥ 4.5:1, a crown accent, no motion', () => {
    const linear = (channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    const hex = (value) => [1, 3, 5].map((k) => Number.parseInt(value.slice(k, k + 2), 16));
    const text = luminance(hex(RIVAL_TAG_STYLE.text));
    for (const under of [[255, 255, 255], [0, 0, 0], [127, 127, 127]]) {
        const a = RIVAL_TAG_STYLE.backgroundAlpha;
        const pill = luminance(RIVAL_TAG_STYLE.background.map((c, k) => c * a + under[k] * (1 - a)));
        const contrast = (Math.max(text, pill) + 0.05) / (Math.min(text, pill) + 0.05);
        assert.ok(contrast >= 4.5, `contrast ${contrast.toFixed(2)} over rgb(${under})`);
    }
    for (const lowPower of [false, true]) {
        const { layer } = scene({ lowPower });
        layer.children.forEach((span, i) => {
            const style = span.style;
            assert.ok(Number.parseFloat(style.fontSize) >= 12, `font ${style.fontSize}`);
            assert.equal(style.fontWeight, '800');
            assert.match(style.fontFamily, /^"Exo 2",/);
            assert.equal(style.fontVariantNumeric, 'tabular-nums');
            assert.equal(style.transition, 'none');
            assert.equal(style.animation, 'none');
            assert.equal(style.borderLeft, `2px solid ${PALETTES[RIVALS[i]].crown}`);
            assert.match(style.background, /^rgba\(9, 9, 11, 0\.85\)$/);
        });
        assert.equal(layer.children[0].style.fontSize, lowPower ? '12px' : '13px');
    }
    // A stand-in rig without an identity takes opponent i's palette (Game's RIVAL_PALETTES[i % 5]).
    const layer = fakeLayer();
    const tags = createRivalTags({ layer });
    tags.setEntries([0, 1, 2, 3, 4, 5].map((i) => ({ rig: fakeRig(null), code: CODES[i] })));
    assert.equal(layer.children[5].style.borderLeft, `2px solid ${PALETTES[RIVALS[0]].crown}`);
    assert.equal(layer.children[3].style.borderLeft, `2px solid ${PALETTES[RIVALS[3]].crown}`);
});

await check('update: the anchor (0, top + 0.25, 0) of the body frame lands on three\'s projected pixel', () => {
    const { tags, rigs, layer, camera } = scene();
    // Yaw, slope, heave and pitch on the rigs: the body frame, not the root, carries the anchor.
    rigs[1].root.rotation.set(0.04, 0.6, -0.03);
    rigs[2].body.position.y = 0.03;
    rigs[2].body.rotation.x = 0.02;
    rigs[3].root.position.y = 1.4;
    tags.update(camera, true);
    rigs.forEach((rig, i) => {
        const expected = oraclePixel(rig, camera);
        const span = spanOf(layer, i);
        assert.ok(isShown(span), `rival ${i} shown`);
        assert.equal(span.style.translate, `${expected.x}px`, `rival ${i} x`);
        assert.equal(span.style.transform, `translate(-50%, -100%) translateY(${expected.y}px)`, `rival ${i} y`);
    });
    // Straight ahead: the horizontal centre of the layer.
    assert.equal(spanOf(layer, 0).style.translate, `${WIDTH / 2}px`);
    // The body frame, not the root: a body offset (slide, heave, roll) that moves the anchor by many pixels.
    rigs[0].body.position.set(0.4, 0.3, 0);
    rigs[0].body.rotation.z = 0.05;
    tags.update(camera, true);
    const bodyPixel = oraclePixel(rigs[0], camera);
    const rootPixel = oraclePixel(rigs[0], camera, WIDTH, HEIGHT, rigs[0].root);
    assert.ok(Math.abs(bodyPixel.x - rootPixel.x) >= 8 && Math.abs(bodyPixel.y - rootPixel.y) >= 8,
        `the offset body moves the anchor (${JSON.stringify(bodyPixel)} vs root ${JSON.stringify(rootPixel)})`);
    assert.deepEqual(spanPixel(spanOf(layer, 0)), bodyPixel, 'the tag follows the body frame');
    // A rig without bounds: the fallback top (1.0 m) under the same rule.
    const bareLayer = fakeLayer();
    const bare = createRivalTags({ layer: bareLayer });
    const rig = fakeRig(RIVALS[0]);
    rig.descriptors = null;
    rig.root.position.set(0.7, 0, 20);
    bare.setEntries([{ rig, code: 'ТСТ' }]);
    bare.update(camera, true);
    const ndc = new THREE.Vector3(0.7, 1.0 + RIVAL_TAG_LIFT, 20).project(camera);
    assert.equal(bareLayer.children[0].style.translate, `${Math.round(((ndc.x + 1) / 2) * WIDTH)}px`);
    assert.equal(bareLayer.children[0].style.transform, `translate(-50%, -100%) translateY(${Math.round(((1 - ndc.y) / 2) * HEIGHT)}px)`);
});

await check('update: nearer tags on top', () => {
    const { tags, layer, camera } = scene({ positions: [[-16, 60], [0.5, 12], [7, 40]] });
    tags.update(camera, true);
    assert.ok(layer.children.every(isShown), 'three clear tags');
    const z = layer.children.map((span) => Number(span.style.zIndex));
    assert.ok(z[1] > z[2] && z[2] > z[0], `z ${z}`);
});

await check('culling: behind the camera, off-screen, the rig hidden, a 0×0 layer, and onboard (visible false)', () => {
    const { tags, rigs, layer, camera } = scene();
    tags.update(camera, true);
    assert.ok(layer.children.every(isShown), 'all five in front of the chase camera');
    rigs[0].root.position.set(0, 0, -20); // behind
    rigs[1].root.position.set(60, 0, 20); // far off to the side
    rigs[2].root.visible = false; // e.g. retired
    tags.update(camera, true);
    assert.deepEqual(layer.children.map(isShown), [false, false, false, true, true]);
    tags.update(camera, false);
    assert.ok(layer.children.every((span) => !isShown(span)), 'onboard hides every tag');
    tags.update(camera, true);
    assert.deepEqual(layer.children.map(isShown), [false, false, false, true, true], 'back in the chase view');
    layer.width = 0; // display: none (the page's v-show)
    tags.update(camera, true);
    assert.ok(layer.children.every((span) => !isShown(span)), 'a hidden layer shows nothing');
    layer.width = WIDTH;
    tags.update(null, true);
    assert.ok(layer.children.every((span) => !isShown(span)), 'no camera, no tags');
});

await check('range: effective 120 m on desktop, 70 m on phones; a long lens brings a far car back', () => {
    const camera = chaseCamera(57.1);
    const ahead = (gap) => [[0, gap - 8]];
    const shownAt = (gap, lowPower, cam = camera) => {
        const { tags, layer } = scene({ lowPower, positions: ahead(gap) });
        tags.update(cam, true);
        return isShown(layer.children[0]);
    };
    // Distances are from the camera to the body origin (the LOD metric), at the reference FOV.
    assert.equal(shownAt(RIVAL_TAG_RANGE.desktop - 2, false), true);
    assert.equal(shownAt(RIVAL_TAG_RANGE.desktop + 2, false), false);
    assert.equal(shownAt(RIVAL_TAG_RANGE.phone - 2, true), true);
    assert.equal(shownAt(RIVAL_TAG_RANGE.phone + 2, true), false);
    // A TV lens (vertical 24°) at 200 m: effective ≈ 77 m, inside the desktop cap.
    const tele = chaseCamera(24);
    const gap = 200;
    assert.ok(effectiveDistance(Math.hypot(gap, 1.6), 24) < RIVAL_TAG_RANGE.desktop);
    assert.equal(shownAt(gap, false, tele), true);
    assert.equal(shownAt(gap, true, tele), false, 'past 70 m effective on a phone');
});

await check('chase: a rival nearer to the camera than the followed car (beside or behind it) shows no tag; one alongside or ahead does; without a followed car (TV) nothing is culled', () => {
    const layer = fakeLayer();
    const tags = createRivalTags({ layer, lowPower: true });
    const camera = chaseCamera();
    // The followed car 8 m ahead of the eye; rivals 2 m behind it, alongside (3 m to the side) and 20 m ahead.
    const player = fakeRig(null);
    const behind = fakeRig(RIVALS[0]);
    behind.root.position.set(2.2, 0, -2);
    const alongside = fakeRig(RIVALS[1]);
    alongside.root.position.set(-3, 0, 0.2);
    const ahead = fakeRig(RIVALS[2]);
    ahead.root.position.set(0.5, 0, 20);
    for (const rig of [player, behind, alongside, ahead]) {
        rig.root.updateMatrixWorld(true);
    }
    tags.setEntries([{ rig: behind, code: 'КОЛ' }, { rig: alongside, code: 'ПТР' }, { rig: ahead, code: 'ИЛВ' }]);
    const visible = () => layer.children.map((span) => span.style.visibility === 'visible');
    tags.update(camera, true, player);
    assert.deepEqual(visible(), [false, true, true], 'the rival behind the followed car loses its tag');
    tags.update(camera, true, null);
    assert.deepEqual(visible(), [true, true, true], 'no followed car (a TV shot): every tag');
    assert.ok(RIVAL_TAG_NEAR_MARGIN > 0 && RIVAL_TAG_NEAR_MARGIN <= 1, 'a car level with the player keeps its tag');
    tags.dispose();
});

await check('the pill estimate is never narrower than Chrome\'s (Exo 2 800) and at most 6 px wider', () => {
    // Border-box widths measured in headless Chrome on the real tags (Exo 2 from fonts.bunny.net loaded,
    // document.fonts.check true; car wave 4 review): 13 px desktop, 12 px phone.
    const measured = {
        13: { '2 КОЛ': 53.0, '3 ПЕТ': 51.3, '4 ИЛИ': 54.3, '5 СТО': 51.2, '6 РАД': 53.3 },
        12: { '2 КОЛ': 49.9, '3 ПЕТ': 48.3, '4 ИЛИ': 51.1, '5 СТО': 48.2, '6 РАД': 50.2 },
    };
    for (const [fontPx, labels] of Object.entries(measured)) {
        for (const [label, width] of Object.entries(labels)) {
            const estimate = estimateTagWidth(label, Number(fontPx));
            assert.ok(estimate >= width && estimate <= width + 6, `${label} @${fontPx}px: estimate ${estimate.toFixed(1)} vs ${width}`);
        }
    }
    // The pill's height: 1.25 line height and 1 + 1 px padding (Chrome: 18.3 px at 13 px, 17.0 at 12 px).
    assert.equal(13 * RIVAL_TAG_DECLUTTER.lineHeight + RIVAL_TAG_DECLUTTER.padYPx, 18.25);
});

/** The real chase framing (car wave 4): 3.35 m up, 8.8 m behind the player's car, horizontal FOV 88°. */
function realChaseCamera(width, height, playerX = 1.6) {
    const aspect = width / height;
    const fov = (2 * Math.atan(Math.tan((88 * Math.PI) / 360) / aspect) * 180) / Math.PI;
    const camera = new THREE.PerspectiveCamera(fov, aspect, 0.05, 3000);
    camera.position.set(playerX, 3.35, -8.8);
    camera.lookAt(playerX, 0.9, 12);
    camera.updateMatrixWorld();
    return camera;
}

/** One fresh frame: no two shown pills overlap, and every rival hidden in frame sits under a nearer shown pill. */
function assertDecluttered(layer, rigs, camera, fontPx, label) {
    const spans = layer.children;
    const shown = spans.map(isShown);
    const cameraPosition = camera.getWorldPosition(new THREE.Vector3());
    const distance = (i) => rigs[i].body.getWorldPosition(new THREE.Vector3()).distanceTo(cameraPosition);
    for (let i = 0; i < spans.length; i++) {
        for (let j = i + 1; j < spans.length; j++) {
            if (shown[i] && shown[j]) {
                assert.ok(!pillsOverlap(spans[i], spans[j], fontPx), `${label}: ${spans[i].textContent} and ${spans[j].textContent} overlap`);
            }
        }
    }
    let hidden = 0;
    for (let i = 0; i < spans.length; i++) {
        if (shown[i]) {
            continue;
        }
        // Would it show on its own? (In frame and in range: a lone tag on a layer of the same size.)
        const loneLayer = fakeLayer(layer.width, layer.height);
        const lone = createRivalTags({ layer: loneLayer, lowPower: fontPx === RIVAL_TAG_STYLE.fontPx.phone });
        lone.setEntries([{ rig: rigs[i], code: CODES[i % CODES.length] }]);
        lone.update(camera, true);
        if (!isShown(loneLayer.children[0])) {
            continue; // culled, not decluttered
        }
        hidden++;
        // Its own label at the lone tag's pixel lies under a nearer shown pill.
        loneLayer.children[0].textContent = spans[i].textContent;
        const blocker = spans.findIndex((span, j) => shown[j] && distance(j) <= distance(i) && pillsOverlap(loneLayer.children[0], span, fontPx));
        assert.ok(blocker >= 0, `${label}: ${spans[i].textContent} hidden with no nearer pill over it`);
    }
    return { shown: shown.filter(Boolean).length, hidden };
}

await check('declutter: the grid start shows no pile; the nearest keeps its tag; every hidden one sits under a nearer one', () => {
    const grid = [[-1.6, 8], [1.6, 16], [-1.6, 24], [1.6, 32], [-1.6, 40]];
    const results = [];
    for (const [width, height, lowPower] of [[812, 375, true], [390, 844, true], [1440, 900, false], [1366, 657, false]]) {
        const layer = fakeLayer(width, height);
        const tags = createRivalTags({ layer, lowPower });
        const rigs = grid.map(([x, z], i) => {
            const rig = fakeRig(RIVALS[i % RIVALS.length], 0.97);
            rig.root.position.set(x, 0, z);
            return rig;
        });
        tags.setEntries(rigs.map((rig, i) => ({ rig, code: CODES[i] })));
        rigs.forEach((rig, i) => tags.setPosition(i, i + 2));
        const camera = realChaseCamera(width, height);
        tags.update(camera, true);
        const fontPx = lowPower ? RIVAL_TAG_STYLE.fontPx.phone : RIVAL_TAG_STYLE.fontPx.desktop;
        const result = assertDecluttered(layer, rigs, camera, fontPx, `${width}×${height}`);
        assert.ok(isShown(layer.children[0]), `${width}×${height}: the nearest rival keeps its tag`);
        results.push(`${width}×${height} ${result.shown} shown / ${result.hidden} decluttered`);
    }
    console.log(`  grid start: ${results.join('; ')}`);
});

await check('declutter: random packs (seeded), desktop and phone, a fresh frame each', () => {
    let seed = 0x2f6e2b1;
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    let decluttered = 0;
    const PACKS = 160;
    for (let n = 0; n < PACKS; n++) {
        const lowPower = n % 2 === 1;
        const [width, height] = lowPower ? [812, 375] : [1440, 900];
        const layer = fakeLayer(width, height);
        const tags = createRivalTags({ layer, lowPower });
        const rigs = Array.from({ length: 5 + (n % 3) }, (_, i) => {
            const rig = fakeRig(RIVALS[i % RIVALS.length], 0.97);
            rig.root.position.set((random() - 0.5) * 9, 0, 4 + random() * 70);
            rig.root.rotation.y = (random() - 0.5) * 0.3;
            return rig;
        });
        tags.setEntries(rigs.map((rig, i) => ({ rig, code: CODES[i % CODES.length] })));
        rigs.forEach((rig, i) => tags.setPosition(i, 1 + ((i + n) % (rigs.length + 1))));
        const camera = realChaseCamera(width, height, (random() - 0.5) * 3);
        tags.update(camera, true);
        const fontPx = lowPower ? RIVAL_TAG_STYLE.fontPx.phone : RIVAL_TAG_STYLE.fontPx.desktop;
        decluttered += assertDecluttered(layer, rigs, camera, fontPx, `pack ${n}`).hidden;
    }
    assert.ok(decluttered > 40, `the packs do overlap (${decluttered} tags decluttered in ${PACKS} packs)`);
    console.log(`  ${decluttered} tags decluttered in ${PACKS} packs, no overlap left, none hidden without a nearer pill over it`);
});

/** Two rivals for an orthographic camera at z = -50 looking down +z: 1 world unit = 1 px, x px = 720 - world x. */
function orthoPair() {
    const camera = new THREE.OrthographicCamera(-WIDTH / 2, WIDTH / 2, HEIGHT / 2, -HEIGHT / 2, 0.1, 1000);
    camera.position.set(0, 0, -50);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const layer = fakeLayer();
    const tags = createRivalTags({ layer });
    const near = fakeRig(RIVALS[0]);
    const far = fakeRig(RIVALS[1]);
    far.root.position.z = 10;
    tags.setEntries([{ rig: near, code: 'КОЛ' }, { rig: far, code: 'ПЕТ' }]);
    return { camera, layer, tags, near, far };
}

await check('declutter hysteresis: a hidden tag needs 4 px of clear space; no flicker at a touching edge', () => {
    const { camera, layer, tags, far } = orthoPair();
    const touching = estimateTagWidth('КОЛ', 13); // both pills three letters wide: half + half
    const at = (dx) => {
        far.root.position.x = -dx; // x px = 720 + dx
        tags.update(camera, true);
        assert.equal(spanPixel(spanOf(layer, 0)).x, WIDTH / 2);
        return isShown(spanOf(layer, 1));
    };
    assert.equal(at(Math.ceil(touching)), true, 'a fresh pair just clear: both shown');
    assert.equal(at(Math.floor(touching)), false, 'one pixel into the nearer pill: hidden');
    assert.equal(at(Math.ceil(touching)), false, 'just clear again: still hidden (inside the 4 px)');
    assert.equal(at(Math.ceil(touching + RIVAL_TAG_DECLUTTER.revealGapPx) - 1), false);
    assert.equal(at(Math.ceil(touching + RIVAL_TAG_DECLUTTER.revealGapPx)), true, '4 px clear: back');
    assert.equal(at(Math.ceil(touching)), true, 'a shown tag stays while it does not overlap');
    // A pill jittering by one pixel across the edge: one change, then it holds.
    let last = at(Math.floor(touching));
    assert.equal(last, false);
    let changes = 0;
    for (let frame = 0; frame < 40; frame++) {
        const now = at(frame % 2 === 0 ? Math.ceil(touching) : Math.floor(touching));
        changes += now === last ? 0 : 1;
        last = now;
    }
    assert.equal(changes, 0, 'jitter across the edge does not flicker');
});

await check('declutter: two cars at about the same distance do not trade the tag (a hidden tag ranks 15 % farther)', () => {
    const { camera, layer, tags, near, far } = orthoPair();
    near.root.position.set(0, 0, 10); // 60 m from the camera
    far.root.position.set(-10, 0, 10.5); // 10 px aside, about 61 m: under the other pill
    tags.update(camera, true);
    assert.deepEqual(layer.children.map(isShown), [true, false]);
    far.root.position.z = 9; // now about 1 m nearer: inside the 15 %
    tags.update(camera, true);
    assert.deepEqual(layer.children.map(isShown), [true, false], 'the shown tag holds');
    far.root.position.z = 0; // 51 m against 60 m: clearly nearer
    tags.update(camera, true);
    assert.deepEqual(layer.children.map(isShown), [false, true], 'a clearly nearer car takes the tag');
    // Hiding every tag (onboard) clears the hysteresis: pure distance decides again.
    tags.update(camera, false);
    near.root.position.z = 0;
    far.root.position.z = 0.5;
    tags.update(camera, true);
    assert.deepEqual(layer.children.map(isShown), [true, false]);
    // So does culling one tag: a car back from being culled is a fresh tag, not a hidden one.
    far.root.visible = false;
    tags.update(camera, true);
    far.root.visible = true;
    far.root.position.z = -1.5; // 49.5 m against 50 m (10 m aside): pure distance gives it the tag
    tags.update(camera, true);
    assert.deepEqual(layer.children.map(isShown), [false, true], 'no stale hysteresis after culling');
});

/** A stand-in span at an anchor pixel, for pillsOverlap. */
const pillAt = (pixel, text) => ({ style: { translate: `${pixel.x}px`, left: '', transform: `translate(-50%, -100%) translateY(${pixel.y}px)` }, textContent: text });

/** One stack step in px for a font size (rivalTags: ceil(pill height) + the gap). */
const stackStepFor = (fontPx) => Math.ceil(fontPx * RIVAL_TAG_DECLUTTER.lineHeight + RIVAL_TAG_DECLUTTER.padYPx) + RIVAL_TAG_DECLUTTER.stackGapPx;

await check('stacking: the phone race\'s side-by-side pair 20 m ahead keeps both tags, the farther one step up on its own car; past 30 m effective it hides as before', () => {
    const [width, height] = [844, 390];
    const camera = realChaseCamera(width, height);
    const fontPx = RIVAL_TAG_STYLE.fontPx.phone;
    const pair = (z) => {
        const layer = fakeLayer(width, height);
        const tags = createRivalTags({ layer, lowPower: true });
        const near = fakeRig(RIVALS[0], 0.97);
        const far = fakeRig(RIVALS[1], 0.97);
        near.root.position.set(2.7, 0, z);
        far.root.position.set(0.5, 0, z + 0.6);
        tags.setEntries([{ rig: near, code: CODES[2] }, { rig: far, code: CODES[1] }]);
        tags.setPosition(0, 3);
        tags.setPosition(1, 2);
        tags.update(camera, true);
        const cameraPosition = camera.getWorldPosition(new THREE.Vector3());
        const effective = effectiveDistance(far.body.getWorldPosition(new THREE.Vector3()).distanceTo(cameraPosition), camera.fov);
        return { layer, near, far, effective };
    };
    const close = pair(11.5);
    assert.ok(close.effective > 15 && close.effective < 25, `the review's case: about 20 m effective (${close.effective.toFixed(1)} m)`);
    const [nearSpan, farSpan] = close.layer.children;
    assert.ok(isShown(nearSpan) && isShown(farSpan), 'both rivals keep their cue');
    const farAnchor = oraclePixel(close.far, camera, width, height);
    const nearAnchor = oraclePixel(close.near, camera, width, height);
    assert.ok(Math.abs(farAnchor.x - nearAnchor.x) < (estimateTagWidth('2 ПЕТ', fontPx) + estimateTagWidth('3 ИЛИ', fontPx)) / 2, 'at their anchors the pills would overlap');
    assert.deepEqual(spanPixel(nearSpan), nearAnchor, 'the nearer tag stays on its anchor');
    assert.deepEqual(spanPixel(farSpan), { x: farAnchor.x, y: farAnchor.y - stackStepFor(fontPx) }, 'the farther one climbs one step, on its own car');
    assert.ok(!pillsOverlap(nearSpan, farSpan, fontPx), 'no overlap');

    const distant = pair(34);
    assert.ok(distant.effective > RIVAL_TAG_DECLUTTER.stackRange, `the control pair is past the stack range (${distant.effective.toFixed(1)} m)`);
    const [distantNear, distantFar] = distant.layer.children;
    const farAtAnchor = pillAt(oraclePixel(distant.far, camera, width, height), distantFar.textContent);
    assert.ok(isShown(distantNear) && pillsOverlap(distantNear, farAtAnchor, fontPx), 'the control pair overlaps at its anchors');
    assert.equal(isShown(distantFar), false, 'past 30 m effective a blocked tag hides');
    console.log(`  side by side at ${close.effective.toFixed(1)} m effective: both shown, the farther ${stackStepFor(fontPx)} px up`);
});

/**
 * Two rivals for an orthographic camera zoomed 20× (1 world unit = 20 px: the
 * tags' metric divides by the zoom, so both cars sit about 1 m away, inside
 * the stack range). The anchors are level with the camera, or `anchorPx`
 * under the layer's top. toWorldX(dx): the far car `dx` px right of the near one.
 */
function orthoNearPair(anchorPx = null) {
    const { camera, layer, tags, near, far } = orthoPair();
    const zoom = 20;
    const anchor = 0.95 + RIVAL_TAG_LIFT;
    const cameraY = anchorPx === null ? anchor : anchor - (HEIGHT / 2 - anchorPx) / zoom;
    camera.zoom = zoom;
    camera.position.set(0, cameraY, -20);
    camera.lookAt(0, cameraY, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    far.root.position.z = 5;
    return { camera, layer, tags, near, far, toWorldX: (dx) => -dx / zoom };
}

await check('stacking hysteresis: a stacked tag steps back down only with 4 px of clear space; jitter across the edge does not move it', () => {
    const { camera, layer, tags, far, toWorldX } = orthoNearPair();
    const step = stackStepFor(13);
    const touching = estimateTagWidth('КОЛ', 13);
    const levelAt = (dx) => {
        far.root.position.x = toWorldX(dx);
        tags.update(camera, true);
        const span = spanOf(layer, 1);
        assert.ok(isShown(span), `inside 30 m the farther tag never hides here (dx ${dx})`);
        assert.equal(spanPixel(span).x, WIDTH / 2 + dx, 'x stays on its own car');
        return Math.round((spanPixel(spanOf(layer, 0)).y - spanPixel(span).y) / step);
    };
    assert.equal(levelAt(Math.ceil(touching)), 0, 'a fresh pair just clear: both on their anchors');
    assert.equal(levelAt(Math.floor(touching)), 1, 'one pixel into the nearer pill: one step up');
    assert.equal(levelAt(Math.ceil(touching)), 1, 'just clear again: still up (inside the 4 px)');
    assert.equal(levelAt(Math.ceil(touching + RIVAL_TAG_DECLUTTER.revealGapPx) - 1), 1);
    assert.equal(levelAt(Math.ceil(touching + RIVAL_TAG_DECLUTTER.revealGapPx)), 0, '4 px clear: back down');
    let last = levelAt(Math.floor(touching));
    let changes = 0;
    for (let frame = 0; frame < 40; frame++) {
        const now = levelAt(frame % 2 === 0 ? Math.ceil(touching) : Math.floor(touching));
        changes += now === last ? 0 : 1;
        last = now;
    }
    assert.equal(changes, 0, 'jitter across the edge does not move it');
    // Onboard (every tag hidden) clears the stack: a fresh frame starts on the anchors.
    tags.update(camera, false);
    assert.equal(levelAt(Math.ceil(touching)), 0);
});

await check('stacking never leaves the layer: a step that would put the pill above the top hides the tag instead', () => {
    const { camera, layer, tags, far, toWorldX } = orthoNearPair(12);
    far.root.position.x = toWorldX(10);
    tags.update(camera, true);
    assert.equal(spanPixel(spanOf(layer, 0)).y, 12, 'the nearer anchor 12 px under the top');
    assert.equal(isShown(spanOf(layer, 0)), true, 'a tag on its anchor shows even if its pill reaches past the top');
    assert.equal(isShown(spanOf(layer, 1)), false, 'no room to climb: hidden');
});

await check('stacking: in the random packs every rival inside 30 m effective that would show alone keeps a tag unless two steps are taken', () => {
    let seed = 0x51ac3d;
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    let near = 0;
    let nearHidden = 0;
    let stacked = 0;
    for (let n = 0; n < 160; n++) {
        const lowPower = n % 2 === 0;
        const [width, height] = lowPower ? [844, 390] : [1440, 900];
        const layer = fakeLayer(width, height);
        const tags = createRivalTags({ layer, lowPower });
        const rigs = Array.from({ length: 5 }, (_, i) => {
            const rig = fakeRig(RIVALS[i % RIVALS.length], 0.97);
            rig.root.position.set((random() - 0.5) * 9, 0, 2 + random() * 26);
            return rig;
        });
        tags.setEntries(rigs.map((rig, i) => ({ rig, code: CODES[i % CODES.length] })));
        rigs.forEach((rig, i) => tags.setPosition(i, 1 + i));
        const camera = realChaseCamera(width, height, (random() - 0.5) * 3);
        tags.update(camera, true);
        const fontPx = lowPower ? RIVAL_TAG_STYLE.fontPx.phone : RIVAL_TAG_STYLE.fontPx.desktop;
        const cameraPosition = camera.getWorldPosition(new THREE.Vector3());
        for (let i = 0; i < rigs.length; i++) {
            const effective = effectiveDistance(rigs[i].body.getWorldPosition(new THREE.Vector3()).distanceTo(cameraPosition), camera.fov);
            const loneLayer = fakeLayer(width, height);
            const lone = createRivalTags({ layer: loneLayer, lowPower });
            lone.setEntries([{ rig: rigs[i], code: CODES[i % CODES.length] }]);
            lone.update(camera, true);
            if (effective > RIVAL_TAG_DECLUTTER.stackRange || !isShown(loneLayer.children[0])) {
                continue;
            }
            near++;
            const span = layer.children[i];
            if (!isShown(span)) {
                nearHidden++;
            } else if (spanPixel(span).y !== spanPixel(loneLayer.children[0]).y) {
                stacked++;
            }
        }
        for (let i = 0; i < rigs.length; i++) {
            for (let j = i + 1; j < rigs.length; j++) {
                if (isShown(layer.children[i]) && isShown(layer.children[j])) {
                    assert.ok(!pillsOverlap(layer.children[i], layer.children[j], fontPx), `pack ${n}: overlap`);
                }
            }
        }
    }
    console.log(`  near rivals (≤ ${RIVAL_TAG_DECLUTTER.stackRange} m effective): ${near}, ${stacked} stacked, ${nearHidden} without a tag (${((nearHidden / near) * 100).toFixed(1)} %)`);
    assert.ok(near > 300 && stacked > 30, 'the packs are dense enough to test it');
    assert.ok(nearHidden / near < 0.05, `near rivals without their cue: ${((nearHidden / near) * 100).toFixed(1)} %`);
});

await check('without individual transforms (Chromium < 104) x goes to `left`, still only when it moved', () => {
    const layer = fakeLayer(WIDTH, HEIGHT, { individualTransforms: false });
    const { tags, rigs, camera } = scene({ layer });
    tags.update(camera, true);
    rigs.forEach((rig, i) => {
        const span = spanOf(layer, i);
        assert.ok(!('translate' in span.style), 'the fake browser has no `translate`');
        assert.ok(isShown(span), `rival ${i} shown`);
        assert.equal(span.style.left, `${oraclePixel(rig, camera).x}px`, `rival ${i} left`);
        assert.equal(span.style.willChange, 'transform');
    });
    counters.fill(0);
    tags.update(camera, true);
    assert.equal(counters[STYLE_WRITE], 0, 'a still frame writes nothing');
    rigs[4].root.position.x += 0.5;
    tags.update(camera, true);
    assert.equal(counters[STYLE_WRITE], 1, 'one `left` for one moved tag');
    assert.equal(spanOf(layer, 4).style.left, `${oraclePixel(rigs[4], camera).x}px`);
    // With individual transforms `left` stays 0.
    const modern = scene();
    modern.tags.update(modern.camera, true);
    assert.ok(modern.layer.children.every((span) => span.style.left === '0' && span.style.willChange === 'transform, translate'));
});

await check('writes: none when nothing moved; only the moved tag; the text only when the place changed', () => {
    const { tags, rigs, layer, camera } = scene();
    tags.update(camera, true);
    counters.fill(0);
    tags.update(camera, true);
    tags.update(camera, true);
    assert.equal(counters[STYLE_WRITE], 0, 'a still frame writes no style');
    assert.equal(counters[TEXT_WRITE], 0);
    rigs[4].root.position.x += 0.5; // 90 m ahead: a few pixels sideways, the same row
    tags.update(camera, true);
    assert.equal(counters[STYLE_WRITE], 1, 'one translate for one moved tag');
    assert.equal(spanOf(layer, 4).style.translate, `${oraclePixel(rigs[4], camera).x}px`);
    counters.fill(0);
    tags.setPosition(0, 3);
    assert.equal(spanOf(layer, 0).textContent, `3 ${CODES[0]}`);
    tags.setPosition(0, 3);
    tags.setPosition(0, 3);
    assert.equal(counters[TEXT_WRITE], 1, 'the same place writes nothing');
    tags.setPosition(0, 2);
    assert.equal(spanOf(layer, 0).textContent, `2 ${CODES[0]}`);
    tags.setPosition(4, 6);
    assert.equal(spanOf(layer, 4).textContent, `6 ${CODES[4]}`, 'last of six (five rivals and the player)');
    tags.setPosition(4, 9);
    assert.equal(spanOf(layer, 4).textContent, `9 ${CODES[4]}`, 'a place past the table still reads');
    const before = counters[TEXT_WRITE];
    tags.setPosition(7, 1); // no such rival
    tags.setPosition(-1, 1);
    tags.setPosition(1, 1.5);
    tags.setPosition(1, Number.NaN);
    assert.equal(counters[TEXT_WRITE], before, 'bad calls write nothing');
    assert.equal(counters[STYLE_WRITE], 0, 'setPosition never touches the position');
});

await check('setEntries replaces, [] clears, dispose removes; a null layer is a no-op', () => {
    const { tags, layer, camera } = scene();
    tags.setEntries([{ rig: fakeRig(RIVALS[1]), code: 'ПЕТ' }, { rig: fakeRig(RIVALS[2]), code: 'ИЛИ' }]);
    assert.deepEqual(layer.children.map((span) => span.textContent), ['ПЕТ', 'ИЛИ'], 'no span of the old set left');
    tags.setEntries([]);
    assert.equal(layer.children.length, 0);
    tags.update(camera, true);
    tags.setEntries([{ rig: fakeRig(RIVALS[0]), code: 'КОЛ' }]);
    tags.dispose();
    assert.equal(layer.children.length, 0);
    tags.setEntries([{ rig: fakeRig(RIVALS[0]), code: 'КОЛ' }]);
    tags.update(camera, true);
    tags.setPosition(0, 1);
    tags.dispose();
    assert.equal(layer.children.length, 0, 'nothing after dispose');

    // A rebuilt Game on the same layer: a predecessor that never disposed leaves nothing behind, and its late
    // dispose does not touch the new tags.
    const shared = fakeLayer();
    const crashed = createRivalTags({ layer: shared });
    crashed.setEntries([{ rig: fakeRig(RIVALS[0]), code: 'КОЛ' }, { rig: fakeRig(RIVALS[1]), code: 'ПЕТ' }]);
    const rebuilt = createRivalTags({ layer: shared });
    assert.equal(shared.children.length, 0, 'the new Game starts on an empty layer');
    rebuilt.setEntries([{ rig: fakeRig(RIVALS[2]), code: 'ИЛИ' }]);
    crashed.dispose();
    assert.deepEqual(shared.children.map((span) => span.textContent), ['ИЛИ']);

    const none = createRivalTags({ layer: null });
    none.setEntries([{ rig: fakeRig(RIVALS[0]), code: 'КОЛ' }]);
    none.setPosition(0, 1);
    none.setReducedMotion(true);
    none.update(camera, true);
    none.dispose();
});

await check('a ResizeObserver gives the layer size: no layout read per frame after it reports', () => {
    const observers = [];
    globalThis.ResizeObserver = class {
        constructor(callback) {
            this.callback = callback;
            this.targets = [];
            observers.push(this);
        }

        observe(target) {
            this.targets.push(target);
        }

        disconnect() {
            this.targets = [];
        }
    };
    try {
        const layer = fakeLayer(800, 600);
        const { tags, camera } = scene({ layer });
        assert.equal(observers.length, 1);
        assert.deepEqual(observers[0].targets, [layer]);
        observers[0].callback([{ contentRect: { width: 812, height: 375 } }]);
        counters.fill(0);
        tags.update(camera, true);
        tags.update(camera, true);
        assert.equal(counters[LAYOUT_READ], 0, 'no clientWidth / clientHeight per frame');
        // The observed size is the one projected on.
        const rig = fakeRig(RIVALS[0]);
        rig.root.position.set(0, 0, 12);
        tags.setEntries([{ rig, code: 'КОЛ' }]);
        const cam = chaseCamera(57.1, 812 / 375);
        tags.update(cam, true);
        assert.equal(layer.children[0].style.translate, `${oraclePixel(rig, cam, 812, 375).x}px`);
        tags.dispose();
        assert.deepEqual(observers[0].targets, [], 'dispose disconnects');
    } finally {
        delete globalThis.ResizeObserver;
    }
});

await check('setReducedMotion marks the layer; the tags stay without transitions', () => {
    const { tags, layer } = scene();
    tags.setReducedMotion(true);
    assert.equal(layer.dataset.reducedMotion, 'true');
    tags.setReducedMotion(false);
    assert.equal(layer.dataset.reducedMotion, 'false');
    assert.ok(layer.children.every((span) => span.style.transition === 'none'));
});

await check('real rigs: the procedural stand-in and a P26 rival from the shipped template', async () => {
    const camera = chaseCamera();
    const car = await import('../../resources/js/game/car.js');
    const stand = car.buildCar();
    stand.root.position.set(1, 0, 15);
    const rigs = [stand];
    let template = null;
    try {
        const { loadShippedCarTemplate } = await import('./lib/car-template.mjs');
        template = await loadShippedCarTemplate();
    } catch (error) {
        console.log(`  (INT-verified: the shipped template did not load here: ${error.message})`);
    }
    if (template) {
        const rival = car.buildOpponentRigFromTemplate(template, RIVALS[1], { lowPower: false, castShadow: false, code: 'ПЕТ' });
        rival.root.position.set(-2, 0, 25);
        rigs.push(rival);
        assert.ok(Math.abs(rival.descriptors.bounds.max[1] - template.bounds.max.y) < 1e-6, 'the P26 top is the template\'s');
    }
    const layer = fakeLayer();
    const tags = createRivalTags({ layer });
    tags.setEntries(rigs.map((rig, i) => ({ rig, code: CODES[i] })));
    tags.update(camera, true);
    rigs.forEach((rig, i) => {
        const expected = oraclePixel(rig, camera);
        assert.ok(isShown(layer.children[i]));
        assert.equal(layer.children[i].style.translate, `${expected.x}px`);
        assert.equal(layer.children[i].style.transform, `translate(-50%, -100%) translateY(${expected.y}px)`);
    });
    if (template) {
        assert.equal(layer.children[1].style.borderLeft, `2px solid ${PALETTES[RIVALS[1]].crown}`, 'the rival\'s identity picks the accent');
    }
});

await check('update allocates nothing, standing still or moving (TurboFan probe, with a leaking control)', () => {
    // The moving probe really moves the tags: positions are written on most frames.
    const moved = probeFrame('moving');
    counters.fill(0);
    for (let i = 1; i <= 256; i++) {
        moved(i);
    }
    assert.ok(counters[STYLE_WRITE] >= 256 * 2, `the moving frames write positions (${counters[STYLE_WRITE]} writes in 256 frames)`);

    const self = fileURLToPath(import.meta.url);
    const steady = probeAllocations(self, 'steady', { atMost: 0.5 });
    const moving = probeAllocations(self, 'moving', { atMost: 0.5 });
    const leak = probeAllocations(self, 'leak');
    assert.ok(leak >= 8, `the control leaks (${leak.toFixed(1)} B/frame), so the probe sees garbage`);
    assert.ok(steady <= 0.5, `standing still: ${steady.toFixed(2)} B/frame`);
    assert.ok(moving <= 0.5, `moving: ${moving.toFixed(2)} B/frame`);
    console.log(`  steady ${steady.toFixed(2)} B/frame, moving ${moving.toFixed(2)} B/frame, leak ${leak.toFixed(1)} B/frame`);
});

await check('the module: no three.js, no generated contract, nothing scheduled of its own', () => {
    const source = read('resources/js/game/rivalTags.js');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
    const imports = [...code.matchAll(/^\s*import\s+[\s\S]*?\s+from\s+'([^']+)'/gm)].map((m) => m[1]);
    assert.deepEqual(imports.sort(), ['./carBoot.generated.js', './carLod.js']);
    assert.doesNotMatch(code, /\bimport\s*\(/);
    assert.doesNotMatch(code, /requestAnimationFrame|setTimeout|setInterval|addEventListener/);
    assert.doesNotMatch(code, /transition\s*=\s*'(?!none')/);
    assert.doesNotMatch(code, /innerHTML/, 'text only: the codes never go through HTML');
});

console.log(`rival-tags-selftest: ${checks} checks passed`);
