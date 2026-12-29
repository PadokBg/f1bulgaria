/**
 * The share images without a browser: the Stories card for a lap and a race
 * (shareCard.js, 1080×1920), the player's 1200×630 result card
 * (shareCard.js buildShareCard) and the static 1200×630 /game card
 * (build-share-image.mjs).
 *
 *   node scripts/game/share-card-selftest.mjs
 *
 * There is no canvas in node and the repo ships no canvas polyfill, so the
 * Story checks run on the pure layout (storyCardLayout) and on a recording 2D
 * context whose measureText is a fixed-advance approximation: enough to prove
 * that everything a viewer must read stays inside the Stories safe zone,
 * that no two lines overlap, that long names shrink or get cut instead of
 * running off the card, and that no full name, no link and no "F1" ever
 * reaches the image. The static card is checked on its SVG source, against
 * the real track data, so its outlines face the same way as the game's
 * minimap. What either looks like is checked by eye in a real browser.
 *
 * Runs without `sharp`: build-share-image.mjs loads it only when it writes
 * the PNG, never on import (checked below), and its PNG steps take sharp as
 * a parameter, so they run here on a stub. Where sharp is installed, one
 * more check renders a track card and a car card for real; elsewhere it says
 * it was skipped.
 *
 * The hero's whole way (E-4's fix round, 22.12.2026) runs on Game.js's own
 * captureParcFerme, cut from the file under test as cockpit-load-selftest
 * does, with the real TV director: the player's finished car gets a picture
 * under the result, where no replay runs, and every card without one draws the
 * track's outline.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';

import {
    SHARE_CARD_HEIGHT, SHARE_CARD_WIDTH,
    STORY_ATTRIBUTION, STORY_HEIGHT, STORY_HERO_HEIGHT, STORY_SAFE_BOTTOM, STORY_SAFE_TOP, STORY_WIDTH,
    buildShareCard, buildStoryCard, drawStoryCard, fitStoryText, heroPicture, paintShareCard, paintStoryCard,
    shortPublicName, storyCardLayout,
} from '../../resources/js/game/shareCard.js';
import { RACE_OPPONENTS, RACE_PENALTY_MS, RACE_TOTAL_LAPS } from '../../resources/js/game/race.js';
import { prepareTrack } from '../../resources/js/game/track.js';
import { createTvDirector } from '../../resources/js/game/tvDirector.js';
import {
    ATTRIBUTION, CAR_CARD_MAX_BYTES, HEIGHT, IMAGE_NAMES, TRACK_ATTRIBUTION, TRACK_CARD_MAX_BYTES, TRACK_NAMES_FILE, TRACKS_DIR, WIDTH,
    carOverlaySvg, composeCarCard, encodePng, fitOutline, loadOutlines, parseArgs, parseTrackNames, readCatalogue, shareImageSvg,
    topDownOutline, trackCardNames, trackImageSvg,
} from './build-share-image.mjs';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

/** A square-ish outline in the minimap's 0..1 space, start at index 0. */
const OUTLINE = [[0.1, 0.2], [0.9, 0.2], [0.95, 0.5], [0.8, 0.85], [0.3, 0.9], [0.05, 0.6]];

const LAP = {
    trackName: 'Baku City Circuit',
    lapMs: 105800,
    sectorsMs: [31250, 40100, 34450],
    playerName: 'Иван Петров',
    state: 'green',
    rank: 3,
    outline: OUTLINE,
};

/** Approximate advance: 0.6 em per code point, like a wide display face. */
const ADVANCE = 0.6;

function recordingContext() {
    const calls = [];
    const ctx = {
        calls,
        font: '10px sans-serif',
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        lineJoin: 'miter',
        lineCap: 'butt',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        letterSpacing: '0px',
        measureText(text) {
            const size = Number(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1] ?? 10);
            return { width: Array.from(text).length * size * ADVANCE };
        },
        fillText(text, x, y) {
            calls.push({
                op: 'fillText', text, x, y, font: this.font, baseline: this.textBaseline,
                color: this.fillStyle, width: this.measureText(text).width,
            });
        },
        fillRect(x, y, w, h) {
            calls.push({ op: 'fillRect', x, y, w, h });
        },
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
    };
    for (const method of ['save', 'restore', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'arcTo', 'fill']) {
        ctx[method] = (...args) => calls.push({ op: method, args });
    }
    // The fill colour too, so a check can tell a chip's tint or a plate.
    ctx.fill = () => calls.push({ op: 'fill', color: ctx.fillStyle });
    ctx.drawImage = (image, ...args) => calls.push({ op: 'drawImage', image, args });
    // The stroke width, so a check can tell where a stroked outline's glow ends.
    ctx.stroke = () => calls.push({ op: 'stroke', lineWidth: ctx.lineWidth });

    return ctx;
}

const texts = (layout) => layout.ops.filter((op) => op.kind === 'text');
const allText = (layout) => texts(layout).map((op) => op.runs.map(([text]) => text).join('')).join('\n');

check('short public name matches App\\Support\\PublicName::short()', () => {
    assert.equal(shortPublicName('Иван Петров'), 'Иван П.');
    assert.equal(shortPublicName('  Иван   Петров  '), 'Иван П.', 'collapses whitespace');
    assert.equal(shortPublicName('Иван Петров'), 'Иван П.', 'a no-break space is whitespace too');
    assert.equal(shortPublicName('Анна-Мария Петрова-Иванова'), 'Анна-Мария П.', 'hyphenated names keep the first token whole');
    assert.equal(shortPublicName('Иван Петров Георгиев'), 'Иван Г.', 'a middle name never leaks');
    assert.equal(shortPublicName('иван петров'), 'иван П.', 'the initial is upper case');
    assert.equal(shortPublicName('Иван'), 'Иван', 'a single token stays as it is');
    assert.equal(shortPublicName('Max 33'), 'Max', 'a last token without letters is dropped');
    assert.equal(shortPublicName('Иван П.'), 'Иван П.', 'idempotent');
    assert.equal(shortPublicName(''), '');
    assert.equal(shortPublicName(null), '');
    assert.equal(shortPublicName(undefined), '');
});

check('the card is 1080×1920 and carries the Падок wordmark with the red period', () => {
    const layout = storyCardLayout(LAP);
    assert.equal(layout.width, 1080);
    assert.equal(layout.height, 1920);
    assert.equal(STORY_WIDTH * 16, STORY_HEIGHT * 9, '9:16');

    const wordmark = texts(layout).find((op) => op.runs[0][0] === 'Падок');
    assert.ok(wordmark, 'wordmark present');
    assert.deepEqual(wordmark.runs[1], ['.', '#e10600']);
    assert.equal(wordmark.family, 'display');
});

check('lap time, sectors, rank and the short name are on the card', () => {
    const text = allText(storyCardLayout(LAP));
    assert.match(text, /1:45\.800/);
    assert.match(text, /S1 31\.250/);
    assert.match(text, /S2 40\.100/);
    assert.match(text, /S3 34\.450/);
    assert.match(text, /Позиция №3/);
    assert.match(text, /Иван П\./);
    assert.match(text, /Baku City Circuit/);
    assert.match(text, /padok\.bg\/game/);
});

check('a full name never reaches the image', () => {
    const text = allText(storyCardLayout({ ...LAP, playerName: 'Иван Петров Георгиев' }));
    assert.doesNotMatch(text, /Петров/);
    assert.doesNotMatch(text, /Георгиев/);
    assert.match(text, /Иван Г\./);
});

check('brand-safe copy: no "F1", no retired product names', () => {
    const text = allText(storyCardLayout({ ...LAP, unofficial: true }));
    assert.doesNotMatch(text, /F1|Ф1/i);
    assert.doesNotMatch(text, /Хронометър|Симулатор/);
    assert.match(text, /ИГРА/);
});

check('an unofficial time says so and claims no rank', () => {
    const text = allText(storyCardLayout({ ...LAP, unofficial: true, rank: 1 }));
    assert.match(text, /\(неофициално\)/);
    assert.doesNotMatch(text, /Позиция/);
});

check('first place is gold, other ranks are not', () => {
    const rankOp = (rank) => texts(storyCardLayout({ ...LAP, rank })).find((op) => op.runs[0][0].startsWith('Позиция'));
    assert.equal(rankOp(1).runs[0][1], '#f5c14e');
    assert.notEqual(rankOp(2).runs[0][1], '#f5c14e');
    assert.equal(rankOp(null), undefined, 'no rank, no line');
    assert.equal(rankOp(0), undefined, 'rank 0 is not a position');
});

check('the time is coloured by the achievement', () => {
    const timeOp = (state) => texts(storyCardLayout({ ...LAP, state })).find((op) => op.size === 176);
    assert.equal(timeOp('purple').runs[0][1], '#e879f9');
    assert.equal(timeOp('green').runs[0][1], '#34d399');
    assert.equal(timeOp('none').runs[0][1], '#ffffff');
    assert.equal(timeOp(undefined).runs[0][1], '#ffffff');
});

check('missing or odd sectors render as a dash, long ones as m:ss.mmm', () => {
    const text = allText(storyCardLayout({ ...LAP, sectorsMs: [null, 134567, Number.NaN, 1000] }));
    assert.match(text, /S1 —/);
    assert.match(text, /S2 2:14\.567/);
    assert.match(text, /S3 —/);
    assert.doesNotMatch(text, /S4/, 'three sectors at most');
    assert.doesNotMatch(allText(storyCardLayout({ ...LAP, sectorsMs: undefined })), /S1/);
});

check('everything a viewer reads sits inside the Stories safe zone', () => {
    for (const layout of [storyCardLayout(LAP), storyCardLayout({ ...LAP, unofficial: true })]) {
        for (const op of texts(layout)) {
            const capTop = op.y - op.size * 0.8;
            assert.ok(capTop >= STORY_SAFE_TOP, `„${op.runs[0][0]}" starts below the top chrome (${capTop})`);
            assert.ok(op.y <= STORY_SAFE_BOTTOM, `„${op.runs[0][0]}" ends above the reply bar (${op.y})`);
            assert.ok(op.x >= 12 && op.x < STORY_WIDTH, 'inside the card, right of the rule');
        }
    }
});

check('the outline is fitted into its box with one scale and starts on the red dot', () => {
    const layout = storyCardLayout(LAP);
    const path = layout.ops.find((op) => op.kind === 'path');
    assert.ok(path, 'outline drawn');
    for (const [x, y] of path.points) {
        assert.ok(x >= 90 - 1e-6 && x <= 990 + 1e-6, `x ${x} inside the box`);
        assert.ok(y >= 450 - 1e-6 && y <= 990 + 1e-6, `y ${y} inside the box`);
        assert.ok(y >= STORY_SAFE_TOP && y <= STORY_SAFE_BOTTOM);
    }
    const xs = path.points.map((p) => p[0]);
    const ys = path.points.map((p) => p[1]);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const spanY = Math.max(...ys) - Math.min(...ys);
    // Source span is 0.9 × 0.7: the aspect must survive the fit.
    assert.ok(Math.abs(spanX / spanY - 0.9 / 0.7) < 1e-6, 'not stretched');
    assert.ok(Math.abs(spanY - 540) < 1e-6 || Math.abs(spanX - 900) < 1e-6, 'fills the box on one axis');

    const dot = layout.ops.filter((op) => op.kind === 'circle').at(-1);
    assert.equal(dot.color, '#e10600');
    assert.deepEqual([dot.cx, dot.cy], path.points[0]);
});

check('the outline is credited to OpenStreetMap (ODbL), between the drawing and the track name', () => {
    const layout = storyCardLayout(LAP);
    const credit = texts(layout).find((op) => op.runs[0][0] === STORY_ATTRIBUTION);
    assert.ok(credit, 'credit present');
    assert.match(STORY_ATTRIBUTION, /© OpenStreetMap contributors/);
    assert.equal(credit.align, 'right');
    assert.equal(credit.x, STORY_WIDTH - 90, 'anchored to the right margin');

    const path = layout.ops.find((op) => op.kind === 'path');
    const drawingBottom = Math.max(...path.points.map((p) => p[1])) + path.strokes[0].width / 2;
    assert.ok(credit.y - credit.size * 0.8 > drawingBottom, 'starts below the drawing and its glow');

    const trackName = texts(layout).find((op) => op.runs[0][0] === LAP.trackName);
    assert.ok(credit.y + credit.size * 0.25 < trackName.y - trackName.size * 0.8, 'ends above the track name');

    // Painted right-aligned: the line ends on the anchor, whatever its width.
    const ctx = recordingContext();
    paintStoryCard(ctx, layout);
    const painted = ctx.calls.find((c) => c.op === 'fillText' && c.text === STORY_ATTRIBUTION);
    assert.ok(Math.abs(painted.x + painted.width - (STORY_WIDTH - 90)) < 1e-6, `right edge ${painted.x + painted.width}`);
});

check('no outline, or a broken one, draws no track instead of a stray line', () => {
    for (const outline of [null, undefined, [], [[0, 0], [1, 1]], [[0, 0], [Number.NaN, 1], [1, 'x']], 'M 0 0']) {
        const layout = storyCardLayout({ ...LAP, outline });
        assert.equal(texts(layout).some((op) => op.runs[0][0] === STORY_ATTRIBUTION), false, 'nothing drawn, nothing to credit');
        assert.equal(layout.ops.some((op) => op.kind === 'path' || op.kind === 'circle'), false, JSON.stringify(outline));
    }
});

check('no player name, no name line (guest)', () => {
    const layout = storyCardLayout({ ...LAP, playerName: null });
    assert.equal(texts(layout).some((op) => op.size === 56), false);
});

check('a long track name shrinks to fit, then gets cut with an ellipsis', () => {
    const ctx = recordingContext();
    const op = texts(storyCardLayout({ ...LAP, trackName: 'Autódromo José Carlos Pace - Interlagos' })).find((o) => o.size === 46);
    const fitted = fitStoryText(ctx, op);
    assert.ok(fitted.size < 46 && fitted.size >= op.minSize, `shrunk to ${fitted.size}`);
    assert.equal(fitted.runs[0][0], 'Autódromo José Carlos Pace - Interlagos', 'shrinking was enough, nothing cut');

    const huge = { ...op, runs: [['Щ'.repeat(120), '#fff']] };
    const cut = fitStoryText(ctx, huge);
    assert.equal(cut.size, op.minSize);
    assert.ok(cut.runs[0][0].endsWith('…'));
    ctx.font = `600 ${cut.size}px x`;
    assert.ok(ctx.measureText(cut.runs[0][0]).width <= op.maxWidth);
});

check('an emoji is cut whole, never into a broken surrogate', () => {
    const ctx = recordingContext();
    const op = { kind: 'text', x: 0, y: 0, family: 'display', weight: 800, size: 20, minSize: 20, maxWidth: 20 * ADVANCE * 4, runs: [['🏎️🏎️🏎️🏎️🏎️', '#fff']] };
    const cut = fitStoryText(ctx, op);
    assert.doesNotMatch(cut.runs[0][0], /[\ud800-\udbff](?![\udc00-\udfff])/, 'no lone high surrogate');
});

check('multi-run text is measured as one line (label + value)', () => {
    const ctx = recordingContext();
    const op = { kind: 'text', x: 0, y: 0, family: 'display', weight: 700, size: 40, minSize: 26, maxWidth: 280, runs: [['S2 ', '#777'], ['12:34.567', '#eee']] };
    const fitted = fitStoryText(ctx, op);
    ctx.font = `700 ${fitted.size}px x`;
    const width = fitted.runs.reduce((sum, [text]) => sum + ctx.measureText(text).width, 0);
    assert.ok(width <= 280, `fits: ${width}`);
    assert.equal(fitted.runs.length, 2, 'the label keeps its own colour');
});

check('the painter replays the layout and every glyph lands on the card', () => {
    const ctx = recordingContext();
    paintStoryCard(ctx, storyCardLayout({ ...LAP, trackName: 'Autódromo José Carlos Pace - Interlagos', playerName: 'Константин-Александър Попов' }));

    const fills = ctx.calls.filter((c) => c.op === 'fillText');
    assert.ok(fills.length >= 10, `${fills.length} text runs painted`);
    for (const call of fills) {
        assert.ok(call.x >= 0 && call.x + call.width <= STORY_WIDTH - 90 + 1e-6, `„${call.text}" stays inside the right margin (${call.x + call.width})`);
        assert.ok(call.y > 0 && call.y < STORY_HEIGHT);
    }
    assert.ok(fills.some((c) => c.text === 'Константин-Александър П.'));
    assert.ok(ctx.calls.some((c) => c.op === 'stroke'), 'outline stroked');
    assert.equal(ctx.calls.filter((c) => c.op === 'save').length, ctx.calls.filter((c) => c.op === 'restore').length, 'balanced save/restore');
});

check('drawStoryCard sizes the canvas it is given and hands it back', () => {
    const ctx = recordingContext();
    const canvas = { width: 300, height: 150, getContext: (type) => (type === '2d' ? ctx : null) };
    const returned = drawStoryCard(canvas, LAP);
    assert.equal(returned, canvas);
    assert.equal(canvas.width, 1080);
    assert.equal(canvas.height, 1920);
    assert.ok(ctx.calls.length > 50);
});

// ---------------------------------------------------------------------------
// Race Story (kind: 'race')
// ---------------------------------------------------------------------------

const RACE = {
    kind: 'race',
    trackName: 'Ред Бул Ринг',
    position: 3,
    totalMs: 334983,
    penalties: 2,
    trackLimits: 1,
    contactFaults: 1,
    playerName: 'Иван Петров',
    outline: OUTLINE,
};

check('race Story: position, total time, format and penalties instead of sectors', () => {
    const text = allText(storyCardLayout(RACE));
    assert.match(text, /^П3$/m);
    assert.match(text, /^Общо 5:34\.983$/m);
    assert.match(text, /^3 обиколки срещу 5 съперници$/m);
    assert.match(text, /^Наказания: \+10\u00a0с \(срязвания: 1, удари: 1\)$/m);
    assert.match(text, /^Ще ме биеш ли\? padok\.bg\/game$/m);
    assert.match(text, /Ред Бул Ринг/);
    assert.match(text, /Иван П\./);
    assert.doesNotMatch(text, /Петров/);
    assert.doesNotMatch(text, /^S\d/m, 'no sectors');
    assert.doesNotMatch(text, /Позиция|Можеш ли по-бързо/);
    assert.match(allText(storyCardLayout(LAP)), /^Можеш ли по-бързо\? padok\.bg\/game$/m, 'the lap card keeps its question');
});

check('race Story: the format and the penalty size come from race.js', () => {
    assert.match(
        allText(storyCardLayout({ ...RACE, laps: undefined, rivals: undefined })),
        new RegExp(`^${RACE_TOTAL_LAPS} обиколки срещу ${RACE_OPPONENTS} съперници$`, 'm'),
    );
    assert.match(
        allText(storyCardLayout({ ...RACE, penalties: 2, trackLimits: undefined })),
        new RegExp(`^Наказания: \\+${(2 * RACE_PENALTY_MS) / 1000}\u00a0с$`, 'm'),
        'no breakdown without both counts',
    );
    assert.match(allText(storyCardLayout({ ...RACE, laps: 1, rivals: 1 })), /^1 обиколка срещу 1 съперник$/m);
});

check('race Story and card: the level before the format (W3.4), none for an unknown one', () => {
    assert.match(allText(storyCardLayout({ ...RACE, laps: 1, level: 'novak' })), /^Новак, 1 обиколка срещу 5 съперници$/m);
    assert.match(allText(storyCardLayout({ ...RACE, level: 'champion' })), /^Шампион, 3 обиколки срещу 5 съперници$/m);
    for (const level of ['legend', 'Novak', 'toString', '', null, undefined, 3]) {
        assert.match(allText(storyCardLayout({ ...RACE, level })), /^3 обиколки срещу 5 съперници$/m, String(level));
    }
    const line = paintedCard({ ...RACE, laps: 1, level: 'pilot' }).fills.filter((c) => c.y === 486).map((c) => c.text).join('');
    assert.equal(line, 'Пилот, 1 обиколка срещу 5 съперници · Наказания: +10\u00a0с (срязвания: 1, удари: 1)');
});

check('race Story: penalties read naturally, and are left out when unknown', () => {
    assert.match(allText(storyCardLayout({ ...RACE, penalties: 0, trackLimits: 0, contactFaults: 0 })), /^Без наказания$/m);
    assert.match(allText(storyCardLayout({ ...RACE, penalties: 1, penaltyMs: 7500 })), /^Наказания: \+7,5\u00a0с \(срязвания: 1, удари: 1\)$/m);
    for (const penalties of [null, undefined, -1, 1.5, Number.NaN]) {
        assert.doesNotMatch(allText(storyCardLayout({ ...RACE, penalties })), /наказани/i, String(penalties));
    }
});

check('race Story: a win is gold, a missing position is a dash, unofficial is marked', () => {
    const headline = (data) => texts(storyCardLayout(data)).find((op) => op.size === 176);
    assert.deepEqual(headline({ ...RACE, position: 1 }).runs[0], ['П1', '#f5c14e']);
    assert.deepEqual(headline({ ...RACE, position: 2 }).runs[0], ['П2', '#ffffff']);
    for (const position of [0, null, 2.5, -1]) {
        assert.equal(headline({ ...RACE, position }).runs[0][0], '—', String(position));
    }
    assert.match(allText(storyCardLayout({ ...RACE, unofficial: true })), /^Общо 5:34\.983 \(неофициално\)$/m);
    assert.match(allText(storyCardLayout({ ...RACE, totalMs: null })), /^Общо —$/m);
    assert.doesNotMatch(allText(storyCardLayout({ ...RACE, totalMs: null, position: null })), /undefined|NaN|null/);
});

check('race Story: brand-safe, no link, no retired names', () => {
    const text = allText(storyCardLayout({ ...RACE, unofficial: true }));
    assert.doesNotMatch(text, /F1|Ф1/i);
    assert.doesNotMatch(text, /Хронометър|Симулатор/);
    assert.doesNotMatch(text, /https?:|rival=|track=/);
    assert.match(text, /ИГРА/);
});

/**
 * The box a painted text op covers: fitted like the painter fits it, the cap
 * height above the baseline (0.8 em) and the descenders below (0.25 em).
 */
function textBox(ctx, op) {
    const { size, runs } = fitStoryText(ctx, op);
    ctx.font = `${op.weight} ${size}px x`;
    const spacing = (op.letterSpacing ?? 0) * runs.reduce((n, [text]) => n + Array.from(text).length, 0);
    const width = runs.reduce((sum, [text]) => sum + ctx.measureText(text).width, 0) + spacing;
    const left = op.align === 'right' ? op.x - width : op.x;

    return {
        label: runs.map(([text]) => text).join(''),
        left,
        right: left + width,
        top: op.y - size * 0.8,
        bottom: op.y + size * 0.25,
    };
}

const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const LONG_TRACK = 'Autódromo José Carlos Pace - Interlagos';
const LONG_PLAYER = 'Константин-Александър Попов';

/** Stands in for the ImageBitmap game.captureParcFerme() resolves with. */
const HERO = Object.freeze({ width: 1080, height: 1056, close() {} });
const GAP_GOLD = Object.freeze({ text: '−0,4\u00a0с от Злато', ahead: true });

const STORY_VARIANTS = {
    'lap': LAP,
    'lap, unofficial': { ...LAP, unofficial: true },
    'lap, long names': { ...LAP, trackName: LONG_TRACK, playerName: LONG_PLAYER, lapMs: 725345, sectorsMs: [134567, 245678, 345100] },
    'lap, hero, week, board, chips, gap': { ...LAP, hero: HERO, week: true, boardSize: 14, sectorStates: ['purple', 'green', 'yellow'], gap: GAP_GOLD },
    'lap, hero, everything long': {
        ...LAP, hero: HERO, week: true, trackName: LONG_TRACK, playerName: LONG_PLAYER, lapMs: 725345, sectorsMs: [134567, 245678, 345100],
        rank: 12345, boardSize: 12345, sectorStates: ['none', 'purple', 'odd'], gap: { text: '+12,3\u00a0с от Бронз', ahead: false },
    },
    'lap, unofficial, hero, week': { ...LAP, unofficial: true, hero: HERO, week: true, gap: GAP_GOLD },
    'race': RACE,
    'race, unofficial': { ...RACE, unofficial: true, totalMs: 1234567, penalties: 12, penaltyMs: 60000, trackLimits: 11, contactFaults: 1 },
    'race, win, no penalties': { ...RACE, position: 1, penalties: 0 },
    'race, long names': { ...RACE, trackName: LONG_TRACK, playerName: LONG_PLAYER },
    'race, the longest level': { ...RACE, level: 'champion', trackName: LONG_TRACK, playerName: LONG_PLAYER, penalties: 12, penaltyMs: 60000, trackLimits: 11, contactFaults: 1 },
    'race, no outline, guest': { ...RACE, outline: null, playerName: null },
    'race, hero, week': { ...RACE, hero: HERO, week: true },
};

check('Story: no two lines overlap, and no text runs into the track drawing (lap and race)', () => {
    const ctx = recordingContext();
    for (const [name, data] of Object.entries(STORY_VARIANTS)) {
        const layout = storyCardLayout(data);
        const boxes = texts(layout).map((op) => textBox(ctx, op));
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                assert.ok(!overlaps(boxes[i], boxes[j]), `${name}: „${boxes[i].label}" overlaps „${boxes[j].label}"`);
            }
        }

        const path = layout.ops.find((op) => op.kind === 'path');
        if (path) {
            const halo = path.strokes[0].width / 2;
            const xs = path.points.map((p) => p[0]);
            const ys = path.points.map((p) => p[1]);
            const drawing = {
                left: Math.min(...xs) - halo,
                right: Math.max(...xs) + halo,
                top: Math.min(...ys) - halo,
                bottom: Math.max(...ys) + halo,
            };
            for (const box of boxes) {
                assert.ok(!overlaps(box, drawing), `${name}: „${box.label}" runs into the drawing`);
            }
        }
    }
});

check('Story: every text of every variant sits inside the safe zone and the side margins', () => {
    const ctx = recordingContext();
    for (const [name, data] of Object.entries(STORY_VARIANTS)) {
        for (const op of texts(storyCardLayout(data))) {
            const box = textBox(ctx, op);
            assert.ok(box.top >= STORY_SAFE_TOP, `${name}: „${box.label}" below the top chrome (${box.top})`);
            assert.ok(box.bottom <= STORY_SAFE_BOTTOM, `${name}: „${box.label}" above the reply bar (${box.bottom})`);
            assert.ok(
                box.left >= 90 - 1e-6 && box.right <= STORY_WIDTH - 90 + 1e-6,
                `${name}: „${box.label}" inside the margins (${box.left}..${box.right})`,
            );
        }
    }
});

check('Story: one left edge; only the headline is indented, next to a rule as tall as it', () => {
    // The sector chips start on the margin and every 300 px after it; their
    // times sit 20 px inside them.
    const CHIP_COLUMNS = [90, 90 + 300, 90 + 600];
    for (const [name, data] of Object.entries(STORY_VARIANTS)) {
        const layout = storyCardLayout(data);
        const headline = texts(layout).find((op) => op.size === 176);
        assert.equal(headline.x, 90 + 36, `${name}: the headline sits right of the rule`);

        const chips = layout.ops.filter((op) => op.kind === 'roundrect');
        chips.forEach((chip, i) => assert.equal(chip.x, CHIP_COLUMNS[i], `${name}: chip ${i + 1} on its column`));

        for (const op of texts(layout)) {
            const label = op.runs.map(([text]) => text).join('');
            // The right-aligned map credit and ribbon, and „ИГРА", nudged 4 px
            // so its letter-spaced capitals line up optically with the wordmark.
            if (op === headline || op.align === 'right' || label === 'ИГРА') {
                continue;
            }
            if (CHIP_COLUMNS.map((x) => x + 20).includes(op.x)) {
                assert.match(label, /^S[123] /, `${name}: only the sector times sit inside the chips`);
                continue;
            }
            assert.equal(op.x, 90, `${name}: „${label}" starts at the margin`);
        }

        // The rule spans the headline's capitals and ends above the next line.
        const rule = layout.ops.find((op) => op.kind === 'rect' && op.x === 90 && op.color === '#e10600');
        const capTop = headline.y - headline.size * 0.8;
        assert.ok(rule.y <= capTop + 2 && rule.y + rule.h >= headline.y, `${name}: the rule covers the headline`);
        const next = texts(layout)
            .filter((op) => op.y > headline.y)
            .reduce((a, b) => (a.y - a.size * 0.8 <= b.y - b.size * 0.8 ? a : b));
        assert.ok(rule.y + rule.h < next.y - next.size * 0.8, `${name}: the rule ends above „${next.runs[0][0]}"`);
    }
});

check('Story: the painted race card lands every glyph inside the margins', () => {
    const ctx = recordingContext();
    paintStoryCard(ctx, storyCardLayout(STORY_VARIANTS['race, unofficial']));
    const fills = ctx.calls.filter((c) => c.op === 'fillText');
    assert.ok(fills.some((c) => c.text === 'П3'));
    for (const call of fills) {
        assert.ok(call.x >= 0 && call.x + call.width <= STORY_WIDTH - 90 + 1e-6, `„${call.text}" (${call.x + call.width})`);
        assert.equal(call.baseline, 'alphabetic');
    }
});

// ---------------------------------------------------------------------------
// W4.11 on the Story: the hero, the week ribbon, „№N от M", chips, the gap
// ---------------------------------------------------------------------------

check('Story hero: the picture fills the top 55 % with its gradients, instead of the outline, still credited', () => {
    assert.equal(STORY_HERO_HEIGHT, 1056, '55 % of 1920');
    const layout = storyCardLayout({ ...LAP, hero: HERO });
    const image = layout.ops.find((op) => op.kind === 'image');
    assert.ok(image, 'hero drawn');
    assert.equal(image.image, HERO);
    assert.deepEqual([image.x, image.y, image.w, image.h], [0, 0, STORY_WIDTH, STORY_HERO_HEIGHT]);

    // One shade over the band: dark under the top chrome and the wordmark
    // down to y 470, clear to y 700, then a fade that ends exactly on the
    // band's edge in the background's colour there; no red glow over the car.
    const shades = layout.ops.filter((op) => op.kind === 'linear' && op.box);
    assert.equal(shades.length, 1);
    const [shade] = shades;
    assert.deepEqual(shade.box, [0, 0, STORY_WIDTH, STORY_HERO_HEIGHT]);
    assert.deepEqual([shade.y0, shade.y1], [0, STORY_HERO_HEIGHT]);
    assert.deepEqual(shade.stops.map(([at]) => Math.round(at * STORY_HERO_HEIGHT)), [0, 470, 700, STORY_HERO_HEIGHT]);
    assert.deepEqual(shade.stops.map(([, color]) => color), ['rgba(10,10,11,0.85)', 'rgba(10,10,11,0)', 'rgba(15,15,18,0)', '#0f0f12']);
    assert.equal(layout.ops.some((op) => op.kind === 'radial'), false);
    assert.ok(layout.ops.indexOf(image) < layout.ops.findIndex((op) => op.kind === 'checker'), 'the chequered band and the rule stay on top');

    assert.equal(layout.ops.some((op) => op.kind === 'path' || op.kind === 'circle'), false, 'no outline');
    assert.ok(texts(layout).some((op) => op.runs[0][0] === STORY_ATTRIBUTION), 'the track in the picture is OSM data too');
    assert.ok(texts(layout).some((op) => op.runs[0][0] === 'Падок'), 'the wordmark stays');

    const ctx = recordingContext();
    paintStoryCard(ctx, layout);
    const drawn = ctx.calls.filter((c) => c.op === 'drawImage');
    assert.equal(drawn.length, 1);
    assert.equal(drawn[0].image, HERO);
    assert.deepEqual(drawn[0].args, [0, 0, 1080, 1056, 0, 0, 1080, 1056], 'the capture size needs no crop');
});

check('Story hero: a missing, released or odd picture falls back to the outline card', () => {
    for (const hero of [null, undefined, { width: 0, height: 0 }, { width: 1080 }, { width: Number.NaN, height: 1 }, { width: '1080', height: '1056' }, 'hero.png', 42]) {
        const layout = storyCardLayout({ ...LAP, hero });
        assert.equal(layout.ops.some((op) => op.kind === 'image'), false, JSON.stringify(hero));
        assert.ok(layout.ops.some((op) => op.kind === 'path'), `outline drawn: ${JSON.stringify(hero)}`);
        assert.ok(layout.ops.some((op) => op.kind === 'radial'), 'the glow is back');
    }
});

check('Story hero: a picture of another shape is cropped like object-fit: cover, centred', () => {
    const ctx = recordingContext();
    paintStoryCard(ctx, storyCardLayout({ ...LAP, hero: { width: 2160, height: 1056 } }));
    const [sx, sy, sw, sh, dx, dy, dw, dh] = ctx.calls.find((c) => c.op === 'drawImage').args;
    assert.deepEqual([sy, sh, dx, dy, dw, dh], [0, 1056, 0, 0, 1080, 1056]);
    assert.equal(sw, 1080, 'one scale: the middle half of the width');
    assert.equal(sx, 540, 'centred');
});

check('week ribbon only on the weekly track, top right, on a red plate', () => {
    const ribbon = (data) => texts(storyCardLayout(data)).find((op) => op.runs[0][0] === 'ПИСТАТА НА СЕДМИЦАТА');
    for (const week of [false, undefined, null, 'monza', 1]) {
        assert.equal(ribbon({ ...LAP, week }), undefined, String(week));
    }
    const op = ribbon({ ...LAP, week: true });
    assert.ok(op, 'ribbon shown');
    assert.equal(op.align, 'right');
    assert.equal(op.pill.color, '#e10600');
    assert.ok(ribbon({ ...RACE, week: true }), 'a race on the weekly track too');

    const ctx = recordingContext();
    paintStoryCard(ctx, storyCardLayout({ ...LAP, week: true }));
    const at = ctx.calls.findIndex((c) => c.op === 'fillText' && c.text === 'ПИСТАТА НА СЕДМИЦАТА');
    const plate = ctx.calls.slice(0, at).filter((c) => c.op === 'fill').at(-1);
    assert.equal(plate.color, '#e10600', 'the plate is painted right before the text');
    const text = ctx.calls[at];
    assert.ok(Math.abs(text.x + text.width - (STORY_WIDTH - 90 - 22)) < 1e-6, 'right-aligned inside the margin');
});

check('„№N от M" only from five laps on the board; below that or unknown, „Позиция №N"', () => {
    const rankLine = (data) => texts(storyCardLayout(data)).find((op) => op.y === 1340)?.runs[0][0];
    assert.equal(rankLine({ ...LAP, rank: 3, boardSize: 5 }), '№3 от 5');
    assert.equal(rankLine({ ...LAP, rank: 3, boardSize: 14 }), '№3 от 14');
    assert.equal(rankLine({ ...LAP, rank: 3, boardSize: 4 }), 'Позиция №3', 'M = 4');
    for (const boardSize of [null, undefined, 0, 4.5, '14', Number.NaN]) {
        assert.equal(rankLine({ ...LAP, rank: 3, boardSize }), 'Позиция №3', String(boardSize));
    }
    assert.equal(rankLine({ ...LAP, rank: 15, boardSize: 14 }), 'Позиция №15', 'never „№15 от 14"');
    assert.equal(rankLine({ ...LAP, rank: 1, boardSize: 9 }), '№1 от 9');
    assert.equal(texts(storyCardLayout({ ...LAP, rank: 1, boardSize: 9 })).find((op) => op.y === 1340).runs[0][1], '#f5c14e', 'first is gold');
    assert.equal(rankLine({ ...LAP, unofficial: true, rank: 3, boardSize: 14 }), '(неофициално)');
});

check('sector chips in their timing colours; unknown states are plain', () => {
    const layout = storyCardLayout({ ...LAP, sectorStates: ['purple', 'green', 'yellow'] });
    const chips = layout.ops.filter((op) => op.kind === 'roundrect');
    assert.deepEqual(chips.map((c) => c.color), ['#e879f929', '#34d39929', '#fbbf2429'], 'the timing colours as a 16 % tint');
    const times = texts(layout).filter((op) => /^S\d /.test(op.runs[0][0]));
    assert.deepEqual(times.map((op) => op.runs[1][1]), ['#e879f9', '#34d399', '#fbbf24'], 'the same colours as the lap time');
    for (const [chip, time] of chips.map((c, i) => [c, times[i]])) {
        assert.ok(time.y - time.size * 0.8 >= chip.y && time.y + time.size * 0.25 <= chip.y + chip.h, 'the time sits inside its chip');
    }

    for (const sectorStates of [null, undefined, 'purple', [], ['toString', 'constructor', '__proto__']]) {
        const plain = storyCardLayout({ ...LAP, sectorStates }).ops.filter((op) => op.kind === 'roundrect');
        assert.equal(plain.length, 3, 'chips stay');
        assert.ok(plain.every((c) => c.color === '#ffffff12'), JSON.stringify(sectorStates));
    }
    assert.equal(storyCardLayout(RACE).ops.some((op) => op.kind === 'roundrect'), false, 'a race has no sectors');
});

check('the gap to Чичо Падок\'s target follows the position, named by the tier, never „Целта"', () => {
    const line = (data) => texts(storyCardLayout(data)).find((op) => op.y === 1340)?.runs.map(([text]) => text).join('');
    assert.equal(line({ ...LAP, gap: GAP_GOLD }), 'Позиция №3  ·  −0,4\u00a0с от Злато');
    assert.equal(line({ ...LAP, rank: null, gap: GAP_GOLD }), '−0,4\u00a0с от Злато');
    assert.equal(line({ ...LAP, unofficial: true, gap: GAP_GOLD }), '(неофициално)', 'an unofficial lap claims no target');
    const colour = (ahead) => texts(storyCardLayout({ ...LAP, gap: { text: 'x', ahead } })).find((op) => op.y === 1340).runs.at(-1)[1];
    assert.equal(colour(true), '#34d399');
    assert.equal(colour(false), '#fbbf24');
    assert.equal(colour(null), '#e4e4e7');
    for (const gap of [null, { text: '' }, { text: 7 }, 'x']) {
        assert.equal(line({ ...LAP, gap }), 'Позиция №3', JSON.stringify(gap));
    }
    for (const data of Object.values(STORY_VARIANTS)) {
        assert.doesNotMatch(allText(storyCardLayout(data)), /Цел/);
    }
});

check('GameShareBar leaves the hero to shareCard.js: one slot per bar, freed on a new result and when the dialog closes', () => {
    const bar = readFileSync(new URL('../../resources/js/Components/Game/GameShareBar.vue', import.meta.url), 'utf8');
    // The loader (size, timeout, race) loads with the images (LD-A108 §2), not with the dialogs.
    assert.doesNotMatch(bar, /Promise\.race|HERO_SIZE|HERO_TIMEOUT|loadHero|heroPicture\(/, 'no hero loader left in the page-side bar');
    assert.match(bar, /buildStoryCard\(data, heroSlot, context\.value\.hero\)/, 'the Story gets the slot and the capture');
    assert.match(bar, /buildShareCard\(cardData\(\), heroSlot, context\.value\.hero\)/, 'the card gets the same slot');
    assert.match(bar, /watch\(\(\) => \[props\.kind, props\.trackSlug, props\.lapMs, props\.totalMs, props\.position\], freeHero\);/, 'a new result frees it');
    assert.match(bar, /onBeforeUnmount\(\(\) => \{[^}]*\bfreeHero\(\);\s*\}\);/, 'closing the dialog frees it');
});

// ---------------------------------------------------------------------------
// The player's 1200×630 result card (buildShareCard)
// ---------------------------------------------------------------------------

const CARD = {
    trackName: 'Ред Бул Ринг',
    lapMs: 92418,
    sectorsMs: [28100, 33200, 31118],
    rank: 2,
    state: 'green',
    challengeUrl: 'https://padok.bg/game?track=red_bull_ring&rival=12',
    outline: OUTLINE,
};

function paintedCard(data) {
    const ctx = recordingContext();
    paintShareCard(ctx, data);

    return { ctx, fills: ctx.calls.filter((c) => c.op === 'fillText') };
}

const cardText = (fills) => fills.map((c) => c.text).join('\n');

const fontSize = (call) => Number(/(\d+(?:\.\d+)?)px/.exec(call.font)[1]);

/**
 * On the 1200×630 card: inside the 60 px side margins and 40 px from the top
 * and bottom; the small map credit may sit lower, under the watermark.
 */
function assertOnCard(call) {
    const bottomMargin = call.text === STORY_ATTRIBUTION ? 12 : 40;
    assert.equal(call.baseline, 'top', `„${call.text}" is top-anchored`);
    assert.ok(call.x >= 0 && call.x + call.width <= SHARE_CARD_WIDTH - 60 + 1e-6, `„${call.text}" horizontal (${call.x + call.width})`);
    assert.ok(call.y >= 40 && call.y + fontSize(call) <= SHARE_CARD_HEIGHT - bottomMargin, `„${call.text}" vertical`);
}

check('1200×630 card: no painted link, the question and padok.bg/game instead', () => {
    const { fills } = paintedCard(CARD);
    const text = cardText(fills);
    assert.doesNotMatch(text, /https?:|rival|track=|Дуел|👻/, 'a link in an image cannot be tapped');
    const question = fills.find((c) => c.text === 'Можеш ли по-бързо? ');
    const domain = fills.find((c) => c.text === 'padok.bg/game');
    assert.ok(question && domain, 'both runs painted');
    assert.equal(question.y, domain.y, 'one line');
    assert.ok(Math.abs(question.x + question.width - domain.x) < 1e-6, 'the domain follows the question');
    assert.match(text, /Падок/);
    assert.match(text, /1:32\.418/);
    assert.match(text, /Ред Бул Ринг/);
    assert.match(text, /Позиция №2/);
    assert.doesNotMatch(text, /\(неофициално\)/);
});

check('1200×630 card: an unofficial lap says so and claims no rank', () => {
    const { fills } = paintedCard({ ...CARD, unofficial: true, rank: 1 });
    const text = cardText(fills);
    assert.match(text, /\(неофициално\)/);
    assert.doesNotMatch(text, /Позиция/);
    const label = fills.find((c) => c.text === '(неофициално)');
    assert.ok(Math.abs(label.x + label.width - (SHARE_CARD_WIDTH - 110)) < 1e-6, 'right-aligned in the rank slot');
});

check('1200×630 card: first place is gold; sectors are formatted like the Story', () => {
    const gold = paintedCard({ ...CARD, rank: 1 }).fills.find((c) => c.text === 'Позиция №1');
    assert.equal(gold.color, '#f5c14e');
    const text = cardText(paintedCard({ ...CARD, sectorsMs: [null, 134567, Number.NaN, 1] }).fills);
    assert.match(text, /S1\n—/);
    assert.match(text, /S2\n2:14\.567/);
    assert.match(text, /S3\n—/);
    assert.doesNotMatch(text, /S4|NaN|null|undefined/);
    assert.doesNotMatch(cardText(paintedCard({ ...CARD, sectorsMs: 'x', rank: null }).fills), /S1|Позиция/);
});

check('1200×630 card: everything stays on the card, long names shrink', () => {
    for (const data of [
        CARD,
        { ...CARD, unofficial: true },
        { ...CARD, trackName: LONG_TRACK.repeat(2), lapMs: 3725345, rank: 1234 },
    ]) {
        const { ctx, fills } = paintedCard(data);
        assert.ok(fills.length >= 6);
        fills.forEach(assertOnCard);
        assert.equal(ctx.calls.filter((c) => c.op === 'save').length, ctx.calls.filter((c) => c.op === 'restore').length, 'balanced save/restore');
    }
});

check('1200×630 card, race: position, total, format and penalties; the race question', () => {
    const race = { ...RACE, rank: 4 };
    const { fills } = paintedCard(race);
    const line = (y) => fills.filter((c) => c.y === y).map((c) => c.text).join('');
    assert.equal(line(250), 'П3');
    assert.equal(line(440), 'Общо 5:34.983');
    assert.equal(line(486), '3 обиколки срещу 5 съперници · Наказания: +10\u00a0с (срязвания: 1, удари: 1)');
    assert.equal(line(545), 'Ще ме биеш ли? padok.bg/game');
    assert.doesNotMatch(cardText(fills), /Позиция|^S\d|Можеш ли|https?:|rival/m, 'no lap rank, no sectors, no link');
    assert.equal(fills.find((c) => c.text === 'П3').color, '#ffffff');
    assert.equal(paintedCard({ ...race, position: 1 }).fills.find((c) => c.text === 'П1').color, '#f5c14e');

    const lineOf = (data, y) => paintedCard(data).fills.filter((c) => c.y === y).map((c) => c.text).join('');
    assert.equal(lineOf({ ...race, penalties: 0 }, 486), '3 обиколки срещу 5 съперници · Без наказания');
    assert.equal(lineOf({ ...race, penalties: null }, 486), '3 обиколки срещу 5 съперници');
    assert.equal(lineOf({ ...race, position: null, totalMs: null }, 250), '—');
    assert.equal(lineOf({ ...race, totalMs: null }, 440), 'Общо —');
    assert.match(cardText(paintedCard({ ...race, unofficial: true }).fills), /\(неофициално\)/);

    for (const data of [
        race,
        { ...race, unofficial: true, totalMs: 3725345, penalties: 12, trackLimits: 11, contactFaults: 1, trackName: LONG_TRACK },
        { ...race, level: 'champion', unofficial: true, totalMs: 3725345, penalties: 12, trackLimits: 11, contactFaults: 1, trackName: LONG_TRACK },
    ]) {
        paintedCard(data).fills.forEach(assertOnCard);
    }
});

check('1200×630 card: the outline is credited to OpenStreetMap (ODbL), under the drawing, clear of the question', () => {
    // A tall outline touches the bottom of its square: the worst case for the credit.
    const TALL = [[0.5, 0], [1, 1], [0, 1]];
    for (const data of [CARD, RACE, { ...CARD, outline: TALL }, { ...RACE, outline: TALL, unofficial: true, trackName: LONG_TRACK }]) {
        const { ctx, fills } = paintedCard(data);
        const credit = fills.find((c) => c.text === STORY_ATTRIBUTION);
        assert.ok(credit, 'credit painted');
        assert.equal(credit.color, '#71717a');
        assert.ok(Math.abs(credit.x + credit.width - (SHARE_CARD_WIDTH - 60)) < 1e-6, 'right-aligned to the watermark');
        assertOnCard(credit);

        // Below the stroked outline and its widest glow.
        const pathYs = ctx.calls.filter((c) => c.op === 'lineTo').map((c) => c.args[1]);
        const glow = Math.max(...ctx.calls.filter((c) => c.op === 'stroke').map((c) => c.lineWidth)) / 2;
        assert.ok(pathYs.length >= 2, 'outline stroked');
        assert.ok(credit.y >= Math.max(...pathYs) + glow, `starts below the drawing (${credit.y} vs ${Math.max(...pathYs) + glow})`);

        // Clear of the „Можеш ли по-бързо? / Ще ме биеш ли? padok.bg/game" line.
        const domain = fills.find((c) => c.text === 'padok.bg/game');
        const question = fills.filter((c) => c.y === domain.y);
        const questionRight = Math.max(...question.map((c) => c.x + c.width));
        assert.ok(credit.y >= domain.y + fontSize(domain), 'below the question line');
        assert.ok(credit.x > questionRight, 'and right of it');
    }

    for (const outline of [null, undefined, [], [[0, 0], [1, 1]], 'M 0 0']) {
        const { fills } = paintedCard({ ...CARD, outline });
        assert.equal(fills.some((c) => c.text === STORY_ATTRIBUTION), false, `no drawing, no credit: ${JSON.stringify(outline)}`);
    }
});

check('card fonts follow the site: Exo 2 falling back to Inter, Inter for text, no Figtree', () => {
    // tailwind.config.js `display: ['"Exo 2"', 'Inter', ...]`: the only faces
    // app.blade.php loads, so a card never falls back to a face the site lacks.
    const tailwind = readFileSync(new URL('../../tailwind.config.js', import.meta.url), 'utf8');
    const display = /display:\s*\[\s*'"Exo 2"',\s*'Inter'/.exec(tailwind);
    assert.ok(display, 'the site display stack is still Exo 2, Inter');

    const fonts = [
        ...paintedCard(CARD).fills.map((c) => c.font),
        ...(() => {
            const ctx = recordingContext();
            paintStoryCard(ctx, storyCardLayout(RACE));
            return ctx.calls.filter((c) => c.op === 'fillText').map((c) => c.font);
        })(),
    ];
    for (const font of fonts) {
        assert.match(font, /\d+px (?:"Exo 2", Inter,|Inter,)/, font);
        assert.doesNotMatch(font, /Figtree/, font);
    }
    assert.ok(fonts.some((font) => font.includes('"Exo 2"')) && fonts.some((font) => /px Inter,/.test(font)));
});

check('1200×630 card: brand-safe', () => {
    for (const data of [{ ...CARD, unofficial: true }, { ...RACE, unofficial: true }]) {
        const text = cardText(paintedCard(data).fills);
        assert.doesNotMatch(text, /F1|Ф1/i);
        assert.doesNotMatch(text, /Хронометър|Симулатор/);
    }
});

/** A 600×630-ish picture: the card crops it to its right half. */
const CARD_HERO_SIZE = Object.freeze({ width: 1080, height: 1056, close() {} });

check('1200×630 card hero: the right half, cropped from the Story\'s picture; the text keeps to the left', () => {
    const { ctx, fills } = paintedCard({ ...CARD, rank: 3, hero: CARD_HERO_SIZE, week: true, boardSize: 14, sectorStates: ['purple', 'green', 'none'], gap: GAP_GOLD });
    const drawn = ctx.calls.filter((c) => c.op === 'drawImage');
    assert.equal(drawn.length, 1);
    const [sx, sy, sw, sh, dx, dy, dw, dh] = drawn[0].args;
    assert.deepEqual([dx, dy, dw, dh], [600, 0, 600, 630], 'the right half');
    assert.deepEqual([sy, sh], [0, 1056], 'full height');
    assert.ok(Math.abs(sw - 1056 * 600 / 630) < 1e-6 && Math.abs(sx - (1080 - sw) / 2) < 1e-6, 'centred, one scale');
    assert.equal(ctx.calls.some((c) => c.op === 'lineTo' && c.args[0] > 600 && c.args[1] > 150), false, 'no outline watermark');

    const credit = fills.find((c) => c.text === STORY_ATTRIBUTION);
    assert.ok(credit, 'still credited');
    assert.equal(credit.color, '#a1a1aa', 'lighter on the darkened foot of the picture');

    // Everything but the top-right status, the ribbon and the credit stays left of the picture.
    const topRight = new Set(['№3 от 14', 'ПИСТАТА НА СЕДМИЦАТА', STORY_ATTRIBUTION]);
    for (const call of fills.filter((c) => !topRight.has(c.text))) {
        assert.ok(call.x + call.width <= 600 - 24 + 1e-6, `„${call.text}" ends at ${call.x + call.width}`);
    }
    fills.forEach(assertOnCard);
    const text = cardText(fills);
    assert.match(text, /^№3 от 14$/m);
    assert.match(text, /^ПИСТАТА НА СЕДМИЦАТА$/m);
    assert.match(text, /^−0,4\u00a0с от Злато$/m);
    assert.match(text, /^S1\n28\.100\nS2\n33\.200\nS3\n31\.118$/m, 'all three sectors, narrower chips');
    assert.equal(ctx.calls.filter((c) => c.op === 'save').length, ctx.calls.filter((c) => c.op === 'restore').length, 'balanced save/restore');
});

check('1200×630 card hero: the long-name worst case still fits beside the picture', () => {
    for (const data of [
        { ...CARD, hero: CARD_HERO_SIZE, trackName: LONG_TRACK.repeat(2), lapMs: 3725345, rank: 1234, boardSize: 99999, sectorsMs: [134567, 245678, 3345100], gap: { text: '+12,3\u00a0с от Бронз', ahead: false } },
        { ...RACE, hero: CARD_HERO_SIZE, level: 'champion', unofficial: true, totalMs: 3725345, penalties: 12, trackLimits: 11, contactFaults: 1, trackName: LONG_TRACK, week: true },
    ]) {
        const { fills } = paintedCard(data);
        fills.forEach(assertOnCard);
        const lap = fills.find((c) => /^\d+:\d\d\.\d{3}$/.test(c.text) && fontSize(c) >= 80);
        if (data.kind !== 'race') {
            assert.ok(lap, 'the lap time is shrunk, never cut');
            assert.ok(lap.x + lap.width <= 576 + 1e-6);
        }
    }
});

check('1200×630 card hero: no picture, a released one or a broken one: the outline card', () => {
    for (const hero of [null, { width: 0, height: 0 }, { width: 1080 }, 'x']) {
        const { ctx, fills } = paintedCard({ ...CARD, hero });
        assert.equal(ctx.calls.some((c) => c.op === 'drawImage'), false, JSON.stringify(hero));
        assert.ok(ctx.calls.filter((c) => c.op === 'lineTo').length >= 2, 'outline drawn');
        assert.equal(fills.find((c) => c.text === STORY_ATTRIBUTION).color, '#71717a');
    }
});

check('1200×630 card: „№N от M" from five on the board, the ribbon only on the weekly track, plates over the hero', () => {
    const status = (data) => paintedCard({ ...CARD, ...data }).fills.find((c) => c.y === 108)?.text;
    assert.equal(status({ rank: 3, boardSize: 5 }), '№3 от 5');
    assert.equal(status({ rank: 3, boardSize: 4 }), 'Позиция №3');
    assert.equal(status({ rank: 3 }), 'Позиция №3');
    assert.equal(paintedCard({ ...RACE, rank: 3, boardSize: 14 }).fills.some((c) => /от 14|Позиция/.test(c.text)), false, 'a race has no lap rank');

    const ribbon = (data) => paintedCard({ ...CARD, ...data }).fills.find((c) => c.text === 'ПИСТАТА НА СЕДМИЦАТА');
    assert.equal(ribbon({}), undefined);
    assert.equal(ribbon({ week: false }), undefined);
    const shown = ribbon({ week: true });
    assert.ok(shown && Math.abs(shown.x + shown.width - (SHARE_CARD_WIDTH - 96)) < 1e-6, 'right-aligned under the chequered band');

    // The status plate darkens over the picture; without it, today's tint.
    const plateBefore = (data, label) => {
        const { ctx } = paintedCard({ ...CARD, ...data });
        const at = ctx.calls.findIndex((c) => c.op === 'fillText' && c.text === label);
        return ctx.calls.slice(0, at).filter((c) => c.op === 'fill').at(-1)?.color;
    };
    assert.equal(plateBefore({ rank: 2 }, 'Позиция №2'), 'rgba(255,255,255,0.08)');
    assert.equal(plateBefore({ rank: 1 }, 'Позиция №1'), 'rgba(245,193,78,0.18)');
    assert.equal(plateBefore({ rank: 2, hero: CARD_HERO_SIZE }, 'Позиция №2'), 'rgba(10,10,12,0.74)');
    assert.equal(plateBefore({ unofficial: true, hero: CARD_HERO_SIZE }, '(неофициално)'), 'rgba(10,10,12,0.74)');
});

check('1200×630 card: sector chips tinted by state, the gap line only for an official lap', () => {
    const CHIP_TINTS = ['#e879f929', '#34d39929', '#fbbf2429', '#ffffff12'];
    const tintsOf = (data) => paintedCard(data).ctx.calls.filter((c) => c.op === 'fill' && CHIP_TINTS.includes(c.color)).map((c) => c.color);
    const { fills } = paintedCard({ ...CARD, sectorStates: ['purple', 'yellow', 'green'], gap: GAP_GOLD });
    assert.deepEqual(tintsOf({ ...CARD, sectorStates: ['purple', 'yellow', 'green'] }), ['#e879f929', '#fbbf2429', '#34d39929']);
    assert.deepEqual(tintsOf(CARD), Array(3).fill('#ffffff12'), 'no states: plain chips');
    assert.equal(fills.find((c) => c.text === '28.100').color, '#e879f9');
    const gap = fills.find((c) => c.text === '−0,4\u00a0с от Злато');
    assert.equal(gap.y, 494);
    assert.equal(gap.color, '#34d399');
    assert.equal(paintedCard({ ...CARD, unofficial: true, gap: GAP_GOLD }).fills.some((c) => c.text.includes('от Злато')), false);
    assert.doesNotMatch(cardText(fills), /Цел/);
});

// ---------------------------------------------------------------------------
// The builders, with a stub document (no canvas in node)
// ---------------------------------------------------------------------------

async function withStubDocument(fonts, run, { blob = (type) => ({ type, size: 1 }) } = {}) {
    const canvases = [];
    const previous = globalThis.document;
    globalThis.document = {
        fonts,
        createElement(tag) {
            assert.equal(tag, 'canvas');
            const ctx = recordingContext();
            const canvas = {
                width: 300,
                height: 150,
                ctx,
                getContext: (type) => (type === '2d' ? ctx : null),
                toBlob: (callback, type) => callback(blob(type)),
            };
            canvases.push(canvas);

            return canvas;
        },
    };
    try {
        return await run(canvases);
    } finally {
        if (previous === undefined) {
            delete globalThis.document;
        } else {
            globalThis.document = previous;
        }
    }
}

const asyncChecks = [];
function checkAsync(name, test) {
    asyncChecks.push([name, test]);
}

checkAsync('buildShareCard and buildStoryCard draw a PNG at the right size, waiting for Cyrillic fonts', async () => {
    const loads = [];
    const fonts = {
        load: (font, sample) => {
            loads.push([font, sample]);
            return Promise.resolve([]);
        },
    };
    await withStubDocument(fonts, async (canvases) => {
        const card = await buildShareCard(CARD);
        assert.equal(card.type, 'image/png');
        assert.deepEqual([canvases[0].width, canvases[0].height], [1200, 630]);
        assert.ok(canvases[0].ctx.calls.some((c) => c.op === 'fillText' && c.text === 'padok.bg/game'));

        const story = await buildStoryCard(RACE);
        assert.equal(story.type, 'image/png');
        assert.deepEqual([canvases[1].width, canvases[1].height], [1080, 1920]);
        assert.ok(canvases[1].ctx.calls.some((c) => c.op === 'fillText' && c.text === 'П3'));
    });
    assert.ok(loads.length >= 6, 'fonts awaited for both cards');
    for (const [font, sample] of loads) {
        assert.match(sample ?? '', /[А-Яа-я]/, `${font}: a Cyrillic sample, or the CDN only fetches the Latin subset`);
    }
    assert.ok(loads.some(([font]) => font.includes('Inter')), 'the text face (Cyrillic) is loaded too');
});

checkAsync('a failing font load never fails the share', async () => {
    const fonts = { load: () => Promise.reject(new Error('blocked CDN')) };
    await withStubDocument(fonts, async () => {
        assert.equal((await buildShareCard({ ...CARD, unofficial: true })).type, 'image/png');
        assert.equal((await buildStoryCard(LAP)).type, 'image/png');
    });
    await withStubDocument(undefined, async () => {
        assert.equal((await buildStoryCard(RACE)).type, 'image/png', 'no Font Loading API');
    });
});

checkAsync('a null blob rejects instead of hanging', async () => {
    await withStubDocument(undefined, async () => {
        await assert.rejects(buildShareCard(CARD), /toBlob/);
        await assert.rejects(buildStoryCard(RACE), /toBlob/);
    }, { blob: () => null });
});

checkAsync('the builders draw the hero they are given, and a released one not at all', async () => {
    const fonts = { load: () => Promise.resolve([]) };
    await withStubDocument(fonts, async (canvases) => {
        await buildShareCard({ ...CARD, hero: CARD_HERO_SIZE });
        await buildStoryCard({ ...LAP, hero: HERO });
        await buildStoryCard({ ...LAP, hero: { width: 0, height: 0, close() {} } });
        const drawn = canvases.map((canvas) => canvas.ctx.calls.filter((c) => c.op === 'drawImage').map((c) => c.image));
        assert.deepEqual(drawn, [[CARD_HERO_SIZE], [HERO], []]);
    });
});

// ---------------------------------------------------------------------------
// The hero's loader (heroPicture), with recorded timers: none is left running
// ---------------------------------------------------------------------------

async function withStubTimers(run) {
    const timers = [];
    const previous = globalThis.setTimeout;
    globalThis.setTimeout = (callback, ms, ...args) => {
        timers.push({ ms, fire: () => callback(...args) });

        return timers.length;
    };
    try {
        return await run(timers);
    } finally {
        globalThis.setTimeout = previous;
    }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

const bitmapCounting = (closed) => ({ width: 1080, height: 1056, close: () => closed.push(1) });

checkAsync('heroPicture asks the page once per slot, at the Story band\'s size, for both images', async () => {
    await withStubTimers(async () => {
        const asked = [];
        const picture = bitmapCounting([]);
        const capture = (size) => {
            asked.push(size);
            return Promise.resolve(picture);
        };
        const slot = {};
        const first = heroPicture(slot, capture);
        assert.equal(heroPicture(slot, capture), first, 'the second image waits for the same picture');
        assert.equal(await first, picture);
        assert.deepEqual(asked, [{ width: STORY_WIDTH, height: STORY_HERO_HEIGHT }], 'asked once, at the band\'s size');
        // The card's right half (600×630) is cropped from that picture: nearly the same shape, little lost.
        const kept = (SHARE_CARD_WIDTH / 2 / SHARE_CARD_HEIGHT) / (STORY_WIDTH / STORY_HERO_HEIGHT);
        assert.ok(kept > 0.9 && kept <= 1, `the crop keeps ${(kept * 100).toFixed(1)} % of the width`);

        // No capture on the page: nothing asked and nothing kept, so a later capture is still asked.
        const empty = {};
        for (const none of [null, undefined, 'hero', {}]) {
            assert.equal(heroPicture(empty, none), null, String(none));
        }
        assert.deepEqual(empty, {});
        assert.equal(await heroPicture(empty, capture), picture);
        assert.equal(asked.length, 2);
    });
});

checkAsync('heroPicture: a throw, a rejection or no answer within 4 s gives no picture', async () => {
    await withStubTimers(async (timers) => {
        assert.equal(await heroPicture({}, () => {
            throw new Error('context lost');
        }), null);
        assert.equal(await heroPicture({}, () => Promise.reject(new Error('no WebGL'))), null);
        const hanging = heroPicture({}, () => new Promise(() => {}));
        assert.equal(timers.at(-1).ms, 4000);
        timers.at(-1).fire();
        assert.equal(await hanging, null, 'the share goes on without the picture');
    });
});

checkAsync('heroPicture: free() closes the picture, also one that arrives late, and the next image asks again', async () => {
    await withStubTimers(async (timers) => {
        const closed = [];
        let asked = 0;
        const capture = () => {
            asked++;
            return Promise.resolve(bitmapCounting(closed));
        };
        const slot = {};
        await heroPicture(slot, capture);
        slot.free();
        await settle();
        assert.equal(closed.length, 1, 'closed at once');
        assert.deepEqual([slot.picture, slot.free], [null, null], 'the slot is empty');
        await heroPicture(slot, capture);
        assert.equal(asked, 2, 'a new result asks again');

        // A picture that comes after the timeout is not drawn, but free() still closes it when it lands.
        let land;
        const late = {};
        const pending = heroPicture(late, () => new Promise((resolve) => {
            land = resolve;
        }));
        timers.at(-1).fire();
        assert.equal(await pending, null);
        late.free();
        land(bitmapCounting(closed));
        await settle();
        assert.equal(closed.length, 2, 'the late picture is closed too');

        // A stale free() never empties the slot of a newer result's picture.
        const stale = {};
        await heroPicture(stale, capture);
        const oldFree = stale.free;
        oldFree();
        const newer = heroPicture(stale, capture);
        oldFree();
        assert.equal(stale.picture, newer);
        assert.equal(typeof stale.free, 'function');
    });
});

checkAsync('given the bar\'s slot, the builders fetch the hero while the fonts load, once for both images', async () => {
    let fontLoads = 0;
    const fonts = {
        load: () => {
            fontLoads++;
            return Promise.resolve([]);
        },
    };
    await withStubTimers(() => withStubDocument(fonts, async (canvases) => {
        let land;
        let asked = 0;
        const capture = () => {
            asked++;
            return new Promise((resolve) => {
                land = resolve;
            });
        };
        const slot = {};
        const card = buildShareCard(CARD, slot, capture);
        await settle();
        assert.ok(fontLoads > 0, 'the fonts are asked for before the picture lands');
        assert.equal(canvases.length, 0, 'nothing is drawn before the picture');
        land(CARD_HERO_SIZE);
        await card;
        await buildStoryCard(LAP, slot, capture);
        assert.equal(asked, 1, 'one capture serves both images');
        // With the slot the page's capture decides: none on the page means the outline, whatever data.hero says.
        await buildStoryCard({ ...LAP, hero: HERO }, {}, null);
        const drawn = canvases.map((canvas) => canvas.ctx.calls.filter((c) => c.op === 'drawImage').map((c) => c.image));
        assert.deepEqual(drawn, [[CARD_HERO_SIZE], [CARD_HERO_SIZE], []]);
    }));
});

// ---------------------------------------------------------------------------
// The hero's whole way: Game.captureParcFerme, on Game.js's own code
// ---------------------------------------------------------------------------

/**
 * captureParcFerme and #isRunOver, each cut from its signature line to its closing brace at the class's indent, the private names made plain, as one
 * class with the file's own HERO_MIN_WIDTH. #render and #fail are the test's. The class text is this repository's own file, never input from outside.
 */
const HeroGame = (() => {
    const lines = readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8').split('\n');
    const member = (head) => {
        const at = lines.indexOf(`    ${head}`);
        assert.ok(at >= 0 && lines.indexOf(`    ${head}`, at + 1) < 0, `Game.js has one member "${head}"`);
        return lines.slice(at, lines.indexOf('    }', at) + 1).join('\n');
    };
    const minimum = lines.filter((line) => /^const HERO_MIN_WIDTH = \d+;$/.test(line));
    assert.equal(minimum.length, 1);
    const body = [member('async captureParcFerme({ width, height }) {'), member('#isRunOver() {')].join('\n\n').replace(/#([A-Za-z_$][\w$]*)/g, '_$1');
    return new Function(`'use strict';\n${minimum[0]}\nreturn class HeroGame {\n${body}\n};`)();
})();
const HERO_TRACK = prepareTrack(JSON.parse(readFileSync(new URL('red_bull_ring.json', TRACKS_DIR), 'utf8')));

/** A Game whose solo lap is in, its car at rest beside the road past the line, on a canvas of that many pixels, the real director with it. */
function finishedGame([width, height], changes = {}) {
    const camera = new THREE.PerspectiveCamera(70, width / height, 0.5, 2200);
    camera.position.set(1, 2, 3);
    camera.updateMatrixWorld();
    const root = new THREE.Object3D();
    const row = 60;
    root.position.set(HERO_TRACK.xs[row] + 3 * HERO_TRACK.nx[row], HERO_TRACK.ys[row], HERO_TRACK.zs[row] + 3 * HERO_TRACK.nz[row]);
    root.rotation.y = Math.atan2(HERO_TRACK.tx[row], HERO_TRACK.tz[row]) + 0.2;
    const rendered = [];
    const uSpeed = { value: 0.4 };
    const game = Object.assign(new HeroGame(), {
        camera,
        canvas: { width, height },
        carRig: { root },
        tvDirector: createTvDirector(camera, HERO_TRACK, null, { rig: { root, descriptors: {} } }),
        gradePass: { uniforms: { uSpeed } },
        halo: { visible: false },
        replay: null,
        race: null,
        raceResult: null,
        sim: { phase: 'finished' },
        clip: null,
        disposed: false,
        failed: false,
        _render() {
            rendered.push({ position: camera.position.toArray(), view: [...camera.matrixWorldInverse.toArray(), ...camera.projectionMatrix.toArray()], speed: uSpeed.value, clip: this.clip });
        },
        _fail(error) {
            this.failed = true;
            this.failure = error;
        },
    }, changes);
    return { game, rendered, root, uSpeed };
}

/** Runs with createImageBitmap as the browser has it: a picture of the size asked for, every cut kept. */
async function withBitmaps(run, make = async (source, x, y, w, h, options) => ({ width: options.resizeWidth, height: options.resizeHeight, close() {} })) {
    const cuts = [];
    const previous = globalThis.createImageBitmap;
    globalThis.createImageBitmap = make && ((source, ...rest) => {
        cuts.push(rest);
        return make(source, ...rest);
    });
    try {
        return await run(cuts);
    } finally {
        globalThis.createImageBitmap = previous;
    }
}

/** The Story of `game`'s result, asked for as the share bar does: whether it drew a picture, or the outline's path. */
async function storyOf(game) {
    const slot = {};
    await withStubTimers(() => heroPicture(slot, (size) => game.captureParcFerme(size)));
    const layout = storyCardLayout({ ...LAP, hero: await slot.picture });
    return layout.ops.some((op) => op.kind === 'image') ? 'picture' : layout.ops.some((op) => op.kind === 'path') ? 'outline' : 'neither';
}

checkAsync('under the result, with no replay, the card shows the player\'s finished car: one frame posed around the car on the screen, cut in the band\'s shape, then the player\'s view drawn again', async () => {
    await withBitmaps(async (cuts) => {
        const clip = { paint() {}, lapMs: 90000 };
        const { game, rendered, root, uSpeed } = finishedGame([1920, 1080], { clip });
        const own = game.camera.position.toArray();
        const view = [...game.camera.matrixWorldInverse.toArray(), ...game.camera.projectionMatrix.toArray()];
        assert.equal(await storyOf(game), 'picture');
        assert.equal(rendered.length, 2);
        const [x, y, z] = rendered[0].position;
        assert.ok(Math.abs(Math.hypot(x - root.position.x, z - root.position.z) - 9) < 1e-6 && Math.abs(y - root.position.y - 1.6) < 1e-6, 'the pose stands around the car on the screen');
        assert.deepEqual([rendered[0].speed, rendered[0].clip], [0, null], 'no speed streaks and no clip in that frame');
        assert.deepEqual(rendered[1], { position: own, view, speed: 0.4, clip }, 'then the player\'s own view to the bit, with both back');
        assert.equal(uSpeed.value, 0.4);
        const [[left, top, width, height, options]] = cuts;
        assert.ok(Math.abs(width / height - STORY_WIDTH / STORY_HERO_HEIGHT) < 1e-9 && height === 1080 && top === 0 && Math.abs(left * 2 + width - 1920) < 1e-9);
        assert.deepEqual([options.resizeWidth, options.resizeHeight], [STORY_WIDTH, STORY_HERO_HEIGHT]);

        // A race's podium, and a replay whatever the lap's state (the lab films the ghost's).
        assert.equal(await storyOf(finishedGame([1920, 1080], { race: {}, raceResult: { position: 3 }, sim: { phase: 'flying' } }).game), 'picture');
        assert.equal(await storyOf(finishedGame([1920, 1080], { replay: { attract: true }, sim: { phase: 'formation' } }).game), 'picture');
    });
});

checkAsync('no picture, so the outline: a run that is not over, a cut under 720 px (every phone), the cockpit view, no director or no place for its lens, a browser or a driver that refuses; without a pose nothing is drawn', async () => {
    const { game: { tvDirector } } = finishedGame([1920, 1080]);
    const standIn = { ...tvDirector, parcFermePose: undefined };
    const none = [
        ['a new lap', [1920, 1080], { sim: { phase: 'formation' } }],
        ['a lap under way', [1920, 1080], { sim: { phase: 'flying' } }],
        ['a race under way, its last lap timed', [1920, 1080], { race: {}, sim: { phase: 'finished' } }],
        ['a phone upright at the best setting', [585, 1266], {}],
        ['a phone lying', [1266, 585], {}],
        ['the lab\'s phone', [399, 720], {}],
        ['a cut one pixel short', [719, 1280], {}],
        ['the cockpit', [1920, 1080], { halo: { visible: true } }],
        ['the director\'s chunk not there', [1920, 1080], { tvDirector: standIn }],
        ['no place between the walls', [1920, 1080], { tvDirector: { ...tvDirector, parcFermePose: () => false } }],
        ['a lost context', [1920, 1080], { failed: true }],
        ['a game torn down', [1920, 1080], { disposed: true }],
    ];
    await withBitmaps(async (cuts) => {
        for (const [label, size, changes] of none) {
            const { game, rendered } = finishedGame(size, changes);
            const before = game.camera.matrixWorld.toArray();
            assert.equal(await storyOf(game), 'outline', label);
            assert.deepEqual([rendered.length, cuts.length], [0, 0], `${label}: nothing drawn, nothing cut`);
            assert.deepEqual(game.camera.matrixWorld.toArray(), before, `${label}: the camera stays`);
        }
        assert.equal(await storyOf(finishedGame([720, 1280]).game), 'picture', '720 px are enough');
        assert.equal(await storyOf(finishedGame([1280, 720]).game), 'picture', 'a 1280×720 window: 736 px');
    });
    await withBitmaps(async () => assert.equal(await storyOf(finishedGame([1920, 1080]).game), 'outline', 'the bitmap is refused'), () => Promise.reject(new Error('InvalidStateError (stub)')));
    await withBitmaps(async () => assert.equal(await storyOf(finishedGame([1920, 1080]).game), 'outline', 'a browser without createImageBitmap'), null);
    await withBitmaps(async () => {
        const { game } = finishedGame([1920, 1080], {
            _render() {
                throw new Error('the driver gave up');
            },
        });
        assert.equal(await storyOf(game), 'outline', 'a frame that fails');
        assert.equal(game.failure.message, 'the driver gave up');
    });
});

check('shareCard.js imports only bgFormat.js, a page-shared leaf, and this selftest never needs sharp', () => {
    const shareCardSource = readFileSync(new URL('../../resources/js/game/shareCard.js', import.meta.url), 'utf8');
    assert.deepEqual(shareCardSource.match(/^[ \t]*import\s.*$/gm), ["import { bgSeconds } from './bgFormat.js';"], 'shareCard.js: nothing of the page\'s own chunk (lazy)');
    assert.doesNotMatch(shareCardSource, /\bimport\s*\(/);

    const builder = readFileSync(new URL('./build-share-image.mjs', import.meta.url), 'utf8');
    assert.doesNotMatch(builder, /^\s*import\s[^;]*['"]sharp['"]/m, 'sharp is never imported statically');
    assert.match(builder, /await import\('sharp'\)/, 'only when the PNG is written');
});

// ---------------------------------------------------------------------------
// Static 1200×630 card (build-share-image.mjs → public/images/og-game.png)
// ---------------------------------------------------------------------------

const CATALOGUE = JSON.parse(readFileSync(new URL('index.json', TRACKS_DIR), 'utf8'));
const trackData = (slug) => JSON.parse(readFileSync(new URL(`${slug}.json`, TRACKS_DIR), 'utf8'));

check('static card: north is up (data +z is north, SVG +y is down)', () => {
    const outline = topDownOutline([[0, 0, 100], [50, 0, 0], [0, 0, -100]]);
    // `+ 0` folds the -0 that negating z = 0 gives; strict deepEqual tells them apart.
    assert.deepEqual(outline.map(([, y]) => y + 0), [-100, 0, 100], 'the northmost point has the smallest y');
    assert.deepEqual(outline.map(([x]) => x), [0, 50, 0], 'east stays right');

    const legacy = topDownOutline([[0, 100], [50, 0], [0, -100]]);
    assert.deepEqual(legacy, outline, 'the old [x, z] format faces the same way');

    // fitOutline scales and shifts but never flips.
    const fitted = fitOutline(outline, { x: 0, y: 0, width: 100, height: 100 });
    assert.ok(fitted[0][1] < fitted[1][1] && fitted[1][1] < fitted[2][1]);
    assert.ok(fitted[0][0] < fitted[1][0]);
});

check('static card: every circuit faces the way the game draws it (prepareTrack + minimap)', () => {
    for (const { slug } of CATALOGUE) {
        const data = trackData(slug);
        const game = prepareTrack(data);
        const outline = topDownOutline(data.points);
        const step = Math.max(1, Math.floor(data.points.length / 160));

        // The minimap draws (xs, zs) as (x, y) up to one scale and shift, so
        // matching prepareTrack point for point is matching the minimap.
        outline.forEach(([x, y], j) => {
            assert.ok(Math.abs(x - game.xs[j * step]) < 0.01, `${slug}: x of point ${j * step}`);
            assert.ok(Math.abs(y - game.zs[j * step]) < 0.01, `${slug}: y of point ${j * step} (mirrored?)`);
        });

        // And independently of the game code: the northmost sampled GPS point
        // is the topmost point on the card.
        const box = { x: 0, y: 0, width: 60, height: 60 };
        const fitted = fitOutline(outline, box);
        const sampledNorth = outline.map((_, j) => data.points[j * step][2]);
        const northmost = sampledNorth.indexOf(Math.max(...sampledNorth));
        const topmost = fitted.map(([, y]) => y).indexOf(Math.min(...fitted.map(([, y]) => y)));
        assert.equal(fitted[topmost][1], fitted[northmost][1], `${slug}: north is up`);
    }
});

check('static card: 1200×630 SVG with every circuit, the wordmark and the OpenStreetMap credit', () => {
    const svg = shareImageSvg(loadOutlines());
    assert.equal(WIDTH, 1200);
    assert.equal(HEIGHT, 630);
    assert.match(svg, /^<svg[^>]* width="1200" height="630" viewBox="0 0 1200 630"/);
    assert.equal((svg.match(/<path /g) ?? []).length, CATALOGUE.length, 'one outline per catalogue track');
    assert.match(svg, />Падок<tspan fill="#e10600">\.<\/tspan>/);
    assert.match(ATTRIBUTION, /© OpenStreetMap contributors/);
    assert.ok(svg.includes(`>${ATTRIBUTION}</text>`), 'credit printed');
    assert.match(svg, new RegExp(`${CATALOGUE.length} писти`));
});

check('static card: brand-safe — no "F1", no retired names, no circuit names', () => {
    const svg = shareImageSvg(loadOutlines());
    const visible = svg.replace(/<[^>]+>/g, ' ');
    assert.doesNotMatch(visible, /F1|Ф1|Формула/i);
    assert.doesNotMatch(visible, /Хронометър|Симулатор/);
    for (const { name, location } of CATALOGUE) {
        assert.ok(!visible.includes(name), `no „${name}" (sponsor brands among them)`);
        assert.ok(!visible.includes(location), `no „${location}"`);
    }
});

// ---------------------------------------------------------------------------
// Track cards (W4.12: --tracks → public/images/og-game/{slug}.png) and the
// car card (--car → og-game.png)
// ---------------------------------------------------------------------------

const TRACK_NAMES = parseTrackNames(readFileSync(TRACK_NAMES_FILE, 'utf8'));
const TRACK_CARDS = trackCardNames(readCatalogue(), TRACK_NAMES);
const trackCardSvg = ({ slug, name }) => trackImageSvg(name, topDownOutline(trackData(slug).points));
const visibleText = (svg) => svg.replace(/<[^>]+>/g, ' ');

check('track cards: every catalogue track has its Bulgarian name, „Шпилберг" for the sponsor-named one', () => {
    assert.deepEqual(TRACK_CARDS.map(({ slug }) => slug), CATALOGUE.map(({ slug }) => slug), 'all of them, catalogue order');
    for (const { slug, name } of TRACK_CARDS) {
        assert.equal(name, IMAGE_NAMES[slug] ?? TRACK_NAMES[slug]);
        assert.match(name, /^\p{Script=Cyrillic}+(?: \p{Script=Cyrillic}+)*$/u, `${slug}: Cyrillic words only`);
    }
    assert.equal(TRACK_CARDS.find(({ slug }) => slug === 'red_bull_ring').name, 'Шпилберг');
    assert.deepEqual(Object.keys(IMAGE_NAMES), ['red_bull_ring'], 'the only sponsor brand among the short names');
});

check('track cards: the names table is read strictly, a missing name fails', () => {
    const php = (lines) => `<?php\n\ndeclare(strict_types=1);\n\nreturn [\n${lines.join('\n')}\n];\n`;
    assert.deepEqual(parseTrackNames(php(["    'monza' => 'Монца',", "    'spa' => 'Спа',"])), { monza: 'Монца', spa: 'Спа' });
    assert.deepEqual(parseTrackNames(php(["    'monza' => 'Монца',"]).replaceAll('\n', '\r\n')), { monza: 'Монца' }, 'CRLF');
    for (const lines of [
        ["    'monza' => 'Монца',", "    // 'spa' => 'Спа',"],
        ["    'monza' => 'Монца',", "    'monza' => 'Монца 2',"],
        ["    'monza' => 'Мон\\'ца',"],
        ["    'monza' => ['name' => 'Монца'],"],
        ["    'monza' => 'Монца'"],
        ["    'Monza' => 'Монца',"],
        ["    'monza' => '',"],
        [],
    ]) {
        assert.throws(() => parseTrackNames(php(lines)), /game-track-names-bg\.php/, JSON.stringify(lines));
    }
    assert.throws(() => parseTrackNames("<?php\n\nreturn config('game.names');\n"), /return \[/);
    assert.throws(() => trackCardNames([{ slug: 'monza' }, { slug: 'new_track' }], { monza: 'Монца' }), /new_track/);
    assert.throws(() => trackCardNames([{ slug: 'toString' }], {}), /toString/, 'no inherited keys');
});

check('track cards: 1200×630, one outline in its box, the name left of it, the wordmark and the credit', () => {
    for (const card of TRACK_CARDS) {
        const svg = trackCardSvg(card);
        assert.match(svg, /^<svg[^>]* width="1200" height="630" viewBox="0 0 1200 630"/);
        assert.equal((svg.match(/<path /g) ?? []).length, 2, `${card.slug}: one outline and its glow`);
        assert.ok(svg.includes(`>${card.name}<tspan fill="#e10600">.</tspan></text>`), `${card.slug}: the name`);
        assert.match(svg, />Падок<tspan fill="#e10600">\.<\/tspan>/);
        assert.ok(svg.includes(`>${TRACK_ATTRIBUTION}</text>`), `${card.slug}: credited`);
        assert.match(svg, />padok\.bg\/game</);

        const size = Number(/<text x="74" y="330"[^>]* font-size="(\d+)"/.exec(svg)[1]);
        assert.ok(size >= 60, `${card.slug}: the name stays big (${size} px)`);
        assert.ok(74 + (Array.from(card.name).length + 1) * size * 0.64 <= 640 - 16, `${card.slug}: the name ends before the outline`);

        const numbers = /<path d="([^"]+)"/.exec(svg)[1].match(/-?\d+(?:\.\d+)?/g).map(Number);
        for (let i = 0; i < numbers.length; i += 2) {
            assert.ok(numbers[i] >= 640 - 0.1 && numbers[i] <= 1140 + 0.1 && numbers[i + 1] >= 70 - 0.1 && numbers[i + 1] <= 540 + 0.1, `${card.slug}: inside the box`);
        }
    }
});

check('track cards: brand-safe — no "F1", no catalogue (Latin, sponsor) names or places', () => {
    for (const card of TRACK_CARDS) {
        const visible = visibleText(trackCardSvg(card));
        assert.doesNotMatch(visible, /F1|Ф1|Формула|Formula/i);
        assert.doesNotMatch(visible, /Хронометър|Симулатор|Ред Бул|Red Bull/i);
        for (const { name, location } of CATALOGUE) {
            assert.ok(!visible.includes(name) && !visible.includes(location), `${card.slug}: no „${name}" / „${location}"`);
        }
    }
    assert.ok(trackImageSvg('A & B <c>', [[0, 0], [1, 0], [1, 1]]).includes('>A &amp; B &lt;c&gt;<tspan'), 'the name is escaped');
});

check('car card: the copy over the render is brand-safe, credited and counts the tracks', () => {
    const svg = carOverlaySvg(CATALOGUE.length);
    assert.match(svg, /^<svg[^>]* width="1200" height="630" viewBox="0 0 1200 630"/);
    assert.match(svg, />Падок<tspan fill="#e10600">\.<\/tspan>/);
    const visible = visibleText(svg);
    assert.match(visible, new RegExp(`${CATALOGUE.length} писти, построени по карта`));
    assert.ok(visible.includes(TRACK_ATTRIBUTION), 'the render shows a track built from OpenStreetMap data');
    assert.match(visible, /padok\.bg\/game/);
    assert.doesNotMatch(visible, /F1|Ф1|Формула|Formula|Хронометър|Симулатор/i);
    for (const { name, location } of CATALOGUE) {
        assert.ok(!visible.includes(name) && !visible.includes(location), `no „${name}" / „${location}"`);
    }
    assert.equal(TRACK_CARD_MAX_BYTES, 200 * 1024);
    assert.equal(CAR_CARD_MAX_BYTES, 300 * 1024);
});

check('build-share-image: the command line', () => {
    assert.deepEqual(parseArgs([]), { tracks: null, car: null, output: null }, 'the default card, unchanged');
    assert.match(parseArgs(['--tracks']).tracks.replaceAll('\\', '/'), /\/public\/images\/og-game\/?$/);
    assert.equal(parseArgs(['--tracks=out/cards']).tracks, resolve('out/cards'));
    assert.deepEqual(parseArgs(['--car=render.png']), { tracks: null, car: resolve('render.png'), output: null });
    assert.deepEqual(parseArgs(['--car=render.png', 'x.png']), { tracks: null, car: resolve('render.png'), output: resolve('x.png') });
    assert.equal(parseArgs(['x.png']).output, resolve('x.png'));
    for (const argv of [['--nope'], ['-x'], ['--car='], ['--tracks='], ['--tracks', '--car=r.png'], ['--tracks', 'x.png'], ['a.png', 'b.png']]) {
        assert.throws(() => parseArgs(argv), Error, JSON.stringify(argv));
    }
});

/** A stand-in for sharp: records each pipeline and returns buffers of the sizes asked for. */
function stubSharp({ sizes = {}, metadata = { width: 1920, height: 1080 } } = {}) {
    const pipelines = [];
    const sharp = (input) => {
        const steps = [];
        const api = {
            metadata: async () => ({ ...metadata }),
            resize: (...args) => (steps.push(['resize', ...args]), api),
            flatten: (...args) => (steps.push(['flatten', ...args]), api),
            composite: (...args) => (steps.push(['composite', ...args]), api),
            png: (options) => (steps.push(['png', options]), api),
            toBuffer: async () => {
                pipelines.push({ input, steps });
                const png = [...steps].reverse().find(([step]) => step === 'png')?.[1] ?? {};
                return Buffer.alloc(sizes[png.palette ? `palette${png.colours}` : 'lossless'] ?? 10);
            },
        };
        return api;
    };

    return { sharp, pipelines };
}

checkAsync('encodePng: lossless when it fits, then 256, 128 and 64 colours, then an error', async () => {
    const fits = stubSharp({ sizes: { lossless: 100 } });
    assert.equal((await encodePng(fits.sharp, Buffer.from('svg'), 200)).length, 100);
    assert.equal(fits.pipelines.length, 1);
    assert.deepEqual(fits.pipelines[0].steps, [['png', { compressionLevel: 9, adaptiveFiltering: true }]]);

    const quantised = stubSharp({ sizes: { lossless: 300, palette256: 250, palette128: 150 } });
    assert.equal((await encodePng(quantised.sharp, Buffer.from('svg'), 200)).length, 150);
    assert.deepEqual(quantised.pipelines.map(({ steps }) => steps[0][1].colours ?? 'lossless'), ['lossless', 256, 128]);
    assert.equal(quantised.pipelines[1].steps[0][1].palette, true);

    const never = stubSharp({ sizes: { lossless: 900, palette256: 800, palette128: 700, palette64: 600 } });
    await assert.rejects(encodePng(never.sharp, Buffer.from('svg'), 200), /64 colours/);
});

checkAsync('composeCarCard: refuses a small render, fills 1200×630 around the car, the copy on top', async () => {
    for (const metadata of [{ width: 599, height: 630 }, { width: 1200, height: 314 }, {}]) {
        await assert.rejects(composeCarCard(stubSharp({ metadata }).sharp, Buffer.from('png'), 24), /at least 600×315/, JSON.stringify(metadata));
    }

    const { sharp, pipelines } = stubSharp({ sizes: { lossless: 1000 } });
    const card = await composeCarCard(sharp, Buffer.from('render'), 24);
    assert.equal(card.length, 1000);
    const [compose, encode] = pipelines;
    assert.equal(String(compose.input), 'render');
    assert.deepEqual(compose.steps.slice(0, 2), [
        ['resize', 1200, 630, { fit: 'cover', position: 'attention' }],
        ['flatten', { background: '#0a0a0b' }],
    ]);
    assert.equal(compose.steps[2][0], 'composite');
    assert.equal(String(compose.steps[2][1][0].input), carOverlaySvg(24), 'the overlay over the render');
    assert.equal(encode.input.length, 1000, 'then encoded within the budget');
});

checkAsync('with sharp: a track card and the car card come out as 1200×630 PNGs within their budgets', async () => {
    let sharp;
    try {
        ({ default: sharp } = await import('sharp'));
    } catch {
        return 'skipped: sharp is not installed here';
    }

    const monza = TRACK_CARDS.find(({ slug }) => slug === 'monza');
    const track = await encodePng(sharp, Buffer.from(trackCardSvg(monza)), TRACK_CARD_MAX_BYTES);
    assert.deepEqual(await sharp(track).metadata().then(({ format, width, height }) => [format, width, height]), ['png', 1200, 630]);
    assert.ok(track.length <= TRACK_CARD_MAX_BYTES, `${track.length} B`);

    // A stand-in render: a dark studio and a red shape off-centre.
    const render = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">
        <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a2d34"/><stop offset="1" stop-color="#0b0c0e"/></linearGradient></defs>
        <rect width="1920" height="1080" fill="url(#g)"/>
        <rect x="980" y="560" width="760" height="240" rx="60" fill="#c0181a"/>
    </svg>`)).png().toBuffer();
    const car = await composeCarCard(sharp, render, CATALOGUE.length);
    assert.deepEqual(await sharp(car).metadata().then(({ format, width, height }) => [format, width, height]), ['png', 1200, 630]);
    assert.ok(car.length <= CAR_CARD_MAX_BYTES, `${car.length} B`);
    await assert.rejects(composeCarCard(sharp, await sharp({ create: { width: 500, height: 300, channels: 3, background: '#000' } }).png().toBuffer(), 24), /at least/);
});

for (const [name, test] of asyncChecks) {
    const skipped = await test();
    if (typeof skipped === 'string') {
        console.log(`- ${name} (${skipped})`);
        continue;
    }
    checks++;
    console.log(`✓ ${name}`);
}

console.log(`Share card: ${checks} checks passed.`);
