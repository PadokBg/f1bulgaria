/**
 * Geometry of the admin creative capture (resources/js/game/creativeCapture.js).
 *
 *   node scripts/game/creative-capture-selftest.mjs
 *
 * The contract that matters: with the stage laid out at captureBox() and
 * Game.setQuality({dpr: box.dpr}), three.js makes the canvas exactly
 * 1080×1920 (9:16) or 1080×1350 (4:5). three.js floors cssWidth × pixelRatio
 * (WebGLRenderer.setSize), so the check replays that floor, exhaustively over
 * every stage size the box can produce. It assumes Game.renderScale = 1; the
 * resolution governor must be held off while capturing, which the last
 * checks pin on Game.js and the page.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    CAPTURE_CAMERAS, CAPTURE_CLIP_SECONDS, CAPTURE_FORMATS, CAPTURE_LOW_POWER_MAX_DPR, CAPTURE_MAX_DPR,
    REELS_OVERLAY_BOTTOM, REELS_OVERLAY_RIGHT, STORIES_CHROME_BOTTOM, STORIES_CHROME_TOP,
    backingSize, captureBox, captureDpr, captureFileName, captureFormat, captureStageStyle, guideRects,
} from '../../resources/js/game/creativeCapture.js';
import { STORY_HEIGHT, STORY_SAFE_BOTTOM, STORY_SAFE_TOP, STORY_WIDTH } from '../../resources/js/game/shareCard.js';

/** Returned by a check whose other half is not wired yet (see the resolution pin below). */
const PENDING = Symbol('pending');

let checks = 0;
let pending = 0;
function check(name, test) {
    if (test() === PENDING) {
        pending++;
        console.log(`… ${name} (PENDING)`);
        return;
    }
    checks++;
    console.log(`✓ ${name}`);
}

const { story, feed } = CAPTURE_FORMATS;
const FORMATS = [story, feed];
const EPS = 1e-9;

/** Common screens: laptop, office monitor, phone landscape and portrait, big monitors. */
const VIEWPORTS = [
    [1440, 900], [1366, 768], [844, 390], [390, 844], [1920, 1080], [2560, 1440],
    [1280, 720], [1536, 864], [360, 640], [3840, 2160], [800, 1280],
];

check('formats: story 9:16 at 1080×1920, feed 4:5 at 1080×1350', () => {
    assert.deepEqual([story.width, story.height, story.label, story.suffix], [1080, 1920, '9:16', '9x16']);
    assert.deepEqual([feed.width, feed.height, feed.label, feed.suffix], [1080, 1350, '4:5', '4x5']);
    for (const format of FORMATS) {
        const [w, h] = format.ratio;
        assert.equal(format.width * h, format.height * w, `${format.id}: ratio is the reduced aspect`);
        assert.ok(Object.isFrozen(format) && Object.isFrozen(format.ratio), 'frozen');
    }
    assert.ok(Object.isFrozen(CAPTURE_FORMATS));
    assert.equal(captureFormat('feed'), feed);
    assert.equal(captureFormat('nope'), story, 'unknown id: story');
    assert.equal(captureFormat(undefined), story);
    assert.equal(CAPTURE_CLIP_SECONDS, 15);
});

check('the Stories bands are shareCard.js STORY_SAFE_*', () => {
    assert.equal(story.width, STORY_WIDTH);
    assert.equal(story.height, STORY_HEIGHT);
    assert.equal(STORIES_CHROME_TOP, STORY_SAFE_TOP);
    assert.equal(STORIES_CHROME_BOTTOM, STORY_HEIGHT - STORY_SAFE_BOTTOM);
});

check('captureDpr: clamp(format.width / cssWidth, 1, maxDpr) plus half a device pixel', () => {
    assert.equal(captureDpr(360, story), 3, 'capped at 3');
    assert.equal(captureDpr(100, story), 3);
    assert.equal(captureDpr(2000, story), 1, 'never below 1');
    assert.equal(captureDpr(1080, story), 1080.5 / 1080);
    assert.equal(captureDpr(540, story), 1080.5 / 540);
    assert.equal(captureDpr(720, story, { maxDpr: 1.5 }), 1.5, 'low-power cap');
    assert.equal(captureDpr(0, story), 3, 'a zero-width stage asks for the cap, not Infinity');
    assert.equal(captureDpr(Number.NaN, story), 3);
    assert.equal(captureDpr(500, story, { maxDpr: Number.NaN }), 1080.5 / 500, 'a broken cap falls back to 3');
    for (let css = 200; css <= 1400; css++) {
        const dpr = captureDpr(css, story);
        const spec = Math.min(3, Math.max(1, 1080 / css));
        assert.ok(dpr >= 1 && dpr <= 3, `${css}: ${dpr}`);
        assert.ok(Math.abs(dpr - spec) <= 0.5 / css + EPS, `${css}: within half a device pixel of the spec formula`);
    }
});

check('a plain format.width / cssWidth would lose a pixel: the headroom is needed', () => {
    // The 1440×900 laptop stage: 468×832 at 1080 / 468 floors to 1080×1919.
    const plain = backingSize(468, 832, 1080 / 468);
    assert.deepEqual([plain.width, plain.height], [1080, 1919], 'IEEE rounding, three.js floor');
    assert.deepEqual(backingSize(468, 832, captureDpr(468, story)), { width: 1080, height: 1920 });

    let short = 0;
    for (const format of FORMATS) {
        const [uw, uh] = format.ratio;
        for (let unit = Math.ceil(format.width / 3 / uw); unit <= format.width / uw; unit++) {
            const plainSize = backingSize(uw * unit, uh * unit, format.width / (uw * unit));
            if (plainSize.width < format.width || plainSize.height < format.height) {
                short++;
            }
        }
    }
    assert.ok(short > 0, 'the unguarded ratio loses a pixel on some stages');
    console.log(`  (the unguarded ratio loses a pixel on ${short} stage sizes)`);
});

check('every stage size the box can produce renders exactly 1080 wide (both formats, DPR caps 3 / 2 / 1.5)', () => {
    for (const format of FORMATS) {
        const [uw, uh] = format.ratio;
        for (const maxDpr of [CAPTURE_MAX_DPR, 2, 2.2, 2.5, CAPTURE_LOW_POWER_MAX_DPR]) {
            const smallest = Math.ceil(format.width / maxDpr / uw - 1e-9);
            for (let unit = smallest; unit <= format.width / uw; unit++) {
                const dpr = captureDpr(uw * unit, format, { maxDpr });
                const backing = backingSize(uw * unit, uh * unit, dpr);
                assert.deepEqual(
                    [backing.width, backing.height],
                    [format.width, format.height],
                    `${format.id} ${uw * unit}×${uh * unit} @ ${dpr} (cap ${maxDpr})`,
                );
            }
        }
    }
});

/** The next double below x (one ulp down): how a computed DPR cap misses a round value. */
function nextDown(x) {
    const bits = new Float64Array([x]);
    new BigInt64Array(bits.buffer)[0] -= 1n;
    return bits[0];
}

function nextUp(x) {
    const bits = new Float64Array([x]);
    new BigInt64Array(bits.buffer)[0] += 1n;
    return bits[0];
}

/** The smallest stage by the formula alone, before captureBox's one-pixel guard. */
function formulaSmallestUnit(format, cap) {
    return Math.ceil(format.width / cap / format.ratio[0] - 1e-9);
}

check('a computed DPR cap a hair under a round value: the guard steps one size up and stays exact', () => {
    const cases = [
        [story, 4.8 / 3, 'the 675×1200 stage would be 1080×1919'],
        [story, nextDown(3), 'the 360×640 stage would be 1079×1919'],
        [story, nextDown(1.5), 'the 720×1280 stage would be 1079×1919'],
        [feed, nextDown(3), 'the 360×450 stage would be 1079×1349'],
        [feed, nextDown(1.5), 'the 720×900 stage would be 1079×1349'],
    ];
    assert.equal(4.8 / 3, 1.5999999999999999, 'a real computed value, not a contrived one');
    for (const [format, cap, why] of cases) {
        const [uw, uh] = format.ratio;
        const unit = formulaSmallestUnit(format, cap);
        const plain = backingSize(uw * unit, uh * unit, captureDpr(uw * unit, format, { maxDpr: cap }));
        assert.ok(plain.width < format.width || plain.height < format.height, `${format.id} cap ${cap}: ${why}`);

        // A phone: the free space is smaller than any stage, so the box is the smallest exact one.
        const box = captureBox({ width: 844, height: 390 }, format, { reservedTop: 56, maxDpr: cap });
        assert.equal(box.cssWidth, uw * (unit + 1), `${format.id} cap ${cap}: one size up`);
        assert.ok(box.exact, `${format.id} cap ${cap}: ${box.backingWidth}×${box.backingHeight}`);
    }
});

check('every cap that makes a stage the smallest, and its neighbours by an ulp: captureBox is exact', () => {
    let guarded = 0;
    let caps = 0;
    for (const format of FORMATS) {
        const [uw] = format.ratio;
        for (let unit = Math.ceil(format.width / CAPTURE_MAX_DPR / uw); unit <= format.width / uw; unit++) {
            const base = format.width / (uw * unit);
            for (const cap of [base, nextDown(base), nextDown(nextDown(base)), nextUp(base)]) {
                if (cap < 1 || cap > CAPTURE_MAX_DPR) {
                    continue;
                }
                caps++;
                const box = captureBox({ width: 120, height: 120 }, format, { maxDpr: cap });
                assert.ok(box.exact, `${format.id} cap ${cap}: ${box.backingWidth}×${box.backingHeight} at ${box.cssWidth}×${box.cssHeight}`);
                assert.ok(box.dpr <= cap && box.cssWidth <= format.width);

                const smallest = formulaSmallestUnit(format, cap);
                const plain = backingSize(uw * smallest, format.ratio[1] * smallest, captureDpr(uw * smallest, format, { maxDpr: cap }));
                if (plain.width < format.width || plain.height < format.height) {
                    guarded++;
                }
            }
        }
    }
    assert.ok(guarded > 0, 'the guard is exercised');
    console.log(`  (${caps} caps; the guard stepped up on ${guarded})`);
});

check('maxDpr is clamped to [1, 3], Game.setQuality()\'s own ceiling', () => {
    assert.equal(captureDpr(100, story, { maxDpr: 10 }), 3);
    assert.equal(captureDpr(100, story, { maxDpr: 0.5 }), 1);

    // Above 3, Game would clamp the DPR and the canvas would come out narrower.
    for (const format of FORMATS) {
        for (const maxDpr of [3.5, 4, nextUp(3)]) {
            const box = captureBox({ width: 844, height: 390 }, format, { reservedTop: 56, maxDpr });
            assert.ok(box.dpr <= CAPTURE_MAX_DPR, `${format.id} cap ${maxDpr}: dpr ${box.dpr}`);
            const game = backingSize(box.cssWidth, box.cssHeight, Math.min(box.dpr, 3));
            assert.deepEqual([game.width, game.height], [format.width, format.height], `${format.id} cap ${maxDpr}`);
        }
        const noHiDpi = captureBox({ width: 844, height: 390 }, format, { maxDpr: 0.5 });
        assert.equal(noHiDpi.cssWidth, format.width, 'a cap under 1 lays the stage out at the full output size');
        assert.ok(noHiDpi.exact);
    }
});

check('backing width 1080 at 1440×900, 1366×768 and 844×390 (and every other common screen)', () => {
    for (const format of FORMATS) {
        for (const [width, height] of VIEWPORTS) {
            for (const reservedTop of [0, 56, 72]) {
                const box = captureBox({ width, height }, format, { reservedTop });
                const label = `${format.id} ${width}×${height} top ${reservedTop}`;
                assert.equal(box.backingWidth, 1080, label);
                assert.equal(box.backingHeight, format.height, label);
                assert.ok(box.exact, label);
                assert.deepEqual(backingSize(box.cssWidth, box.cssHeight, box.dpr), { width: 1080, height: format.height });
            }
        }
    }
});

check('the stage keeps the exact aspect in whole layout pixels, between 1080 / maxDpr and 1080 wide', () => {
    for (const format of FORMATS) {
        for (const maxDpr of [CAPTURE_MAX_DPR, CAPTURE_LOW_POWER_MAX_DPR]) {
            for (const [width, height] of VIEWPORTS) {
                const box = captureBox({ width, height }, format, { reservedTop: 56, maxDpr });
                assert.ok(Number.isInteger(box.cssWidth) && Number.isInteger(box.cssHeight), 'clientWidth is an integer');
                assert.equal(box.cssWidth * format.height, box.cssHeight * format.width, 'exact aspect');
                assert.ok(box.cssWidth <= format.width, 'DPR never below 1');
                assert.ok(box.cssWidth * maxDpr >= format.width - EPS, 'the DPR cap still reaches 1080');
                assert.ok(box.dpr <= maxDpr + EPS && box.dpr >= 1);
                assert.ok(box.exact, `${format.id} ${width}×${height} cap ${maxDpr}`);
            }
        }
    }
});

check('the visible box sits inside the free space, centred, below the toolbar', () => {
    for (const format of FORMATS) {
        for (const [width, height] of VIEWPORTS) {
            for (const [reservedTop, reservedBottom] of [[0, 0], [56, 0], [64, 48]]) {
                const box = captureBox({ width, height }, format, { reservedTop, reservedBottom });
                const label = `${format.id} ${width}×${height} ${reservedTop}/${reservedBottom}`;
                assert.ok(box.left >= -EPS && box.left + box.visualWidth <= width + EPS, `${label}: horizontal`);
                assert.ok(box.top >= reservedTop - EPS, `${label}: below the toolbar`);
                assert.ok(box.top + box.visualHeight <= height - reservedBottom + EPS, `${label}: above the bottom bar`);
                assert.ok(box.scale > 0 && box.scale <= 1);
                assert.ok(Math.abs(box.visualWidth - box.cssWidth * box.scale) < EPS);
                const freeHeight = height - reservedTop - reservedBottom;
                // Touches the free space on at least one axis, or is the full 1080 stage.
                const fillsWidth = Math.abs(box.visualWidth - width) < 1e-6 || Math.abs(box.left * 2 + box.visualWidth - width) < 1e-6;
                assert.ok(fillsWidth, `${label}: centred horizontally`);
                assert.ok(Math.abs(box.top - reservedTop - (freeHeight - box.visualHeight) / 2) < 1e-6, `${label}: centred vertically`);
                if (box.scale < 1) {
                    assert.ok(
                        Math.abs(box.visualWidth - width) < 1e-6 || Math.abs(box.visualHeight - freeHeight) < 1e-6,
                        `${label}: a shrunk stage fills the space on one axis`,
                    );
                }
            }
        }
    }
});

check('desktop needs no transform; a landscape phone is laid out at 360 px and shrunk', () => {
    const laptop = captureBox({ width: 1440, height: 900 }, story, { reservedTop: 56 });
    assert.equal(laptop.scale, 1);
    assert.deepEqual([laptop.cssWidth, laptop.cssHeight], [468, 832]);
    assert.equal(captureStageStyle(laptop).transform, 'none');

    const phone = captureBox({ width: 844, height: 390 }, story, { reservedTop: 56 });
    assert.deepEqual([phone.cssWidth, phone.cssHeight], [360, 640]);
    assert.equal(phone.dpr, 3);
    assert.ok(phone.scale < 1);
    assert.ok(Math.abs(phone.visualHeight - 334) < 1e-9, 'fills the height under the toolbar');

    const lowPowerPhone = captureBox({ width: 844, height: 390 }, story, { reservedTop: 56, maxDpr: CAPTURE_LOW_POWER_MAX_DPR });
    assert.deepEqual([lowPowerPhone.cssWidth, lowPowerPhone.cssHeight], [720, 1280], 'dpr 1.5 needs a 720 px stage');
    assert.equal(lowPowerPhone.backingWidth, 1080);

    const huge = captureBox({ width: 3840, height: 2160 }, story);
    assert.equal(huge.cssWidth, 1080, 'never wider than the output');
    assert.equal(huge.dpr, 1080.5 / 1080);
    assert.equal(huge.scale, 1);
});

check('captureStageStyle is the box as inline CSS', () => {
    const box = captureBox({ width: 844, height: 390 }, feed, { reservedTop: 56 });
    const style = captureStageStyle(box);
    assert.deepEqual(Object.keys(style), ['position', 'left', 'top', 'width', 'height', 'transform', 'transformOrigin']);
    assert.equal(style.position, 'fixed');
    assert.equal(style.width, `${box.cssWidth}px`);
    assert.equal(style.height, `${box.cssHeight}px`);
    assert.equal(style.transform, `scale(${box.scale})`);
    assert.equal(style.transformOrigin, '0 0');
    assert.equal(style.left, `${box.left}px`);
});

check('degenerate viewports never throw or produce NaN', () => {
    for (const viewport of [{ width: 0, height: 0 }, { width: Number.NaN, height: 900 }, {}, null, undefined, { width: -5, height: -5 }]) {
        for (const format of FORMATS) {
            const box = captureBox(viewport, format, { reservedTop: 56 });
            for (const [key, value] of Object.entries(box)) {
                if (typeof value === 'number') {
                    assert.ok(Number.isFinite(value), `${key} of ${JSON.stringify(viewport)}`);
                }
            }
            assert.ok(box.exact, 'the stage itself is still exact; only the on-screen scale collapses');
        }
    }
});

check('story guides: Stories chrome and the approximate Reels overlay, inside the stage', () => {
    const box = captureBox({ width: 1440, height: 900 }, story, { reservedTop: 56 });
    const guides = guideRects(story, box.cssWidth, box.cssHeight);
    assert.deepEqual(guides.map((g) => g.id), ['stories-top', 'stories-bottom', 'reels-bottom', 'reels-right']);

    const byId = Object.fromEntries(guides.map((g) => [g.id, g]));
    const h = box.cssHeight;
    const w = box.cssWidth;
    assert.ok(Math.abs(byId['stories-top'].height - (h * 250) / 1920) < EPS);
    assert.equal(byId['stories-top'].y, 0);
    assert.ok(Math.abs(byId['stories-bottom'].height - (h * 300) / 1920) < EPS);
    assert.ok(Math.abs(byId['stories-bottom'].y + byId['stories-bottom'].height - h) < EPS, 'flush with the bottom');
    assert.ok(Math.abs(byId['reels-bottom'].height - h * REELS_OVERLAY_BOTTOM) < EPS);
    assert.ok(Math.abs(byId['reels-right'].width - w * REELS_OVERLAY_RIGHT) < EPS);
    assert.ok(Math.abs(byId['reels-right'].x + byId['reels-right'].width - w) < EPS, 'flush with the right edge');

    assert.equal(byId['reels-bottom'].approximate, true);
    assert.equal(byId['reels-right'].approximate, true);
    assert.match(byId['reels-bottom'].label, /приблизително/);
    assert.equal(byId['stories-top'].kind, 'chrome');
    assert.equal(byId['reels-right'].kind, 'overlay');

    // At the output size the bands are the card's safe-zone lines.
    const full = Object.fromEntries(guideRects(story, 1080, 1920).map((g) => [g.id, g]));
    assert.equal(full['stories-top'].height, STORY_SAFE_TOP);
    assert.equal(full['stories-bottom'].y, STORY_SAFE_BOTTOM);
});

check('feed guides: centred 1:1 and 3:4 crops', () => {
    const full = Object.fromEntries(guideRects(feed, 1080, 1350).map((g) => [g.id, g]));
    assert.deepEqual(Object.keys(full), ['crop-1x1', 'crop-3x4']);
    assert.deepEqual(
        [full['crop-1x1'].x, full['crop-1x1'].y, full['crop-1x1'].width, full['crop-1x1'].height],
        [0, 135, 1080, 1080],
    );
    assert.deepEqual(
        [full['crop-3x4'].x, full['crop-3x4'].y, full['crop-3x4'].width, full['crop-3x4'].height],
        [33.75, 0, 1012.5, 1350],
    );
    for (const guide of Object.values(full)) {
        assert.equal(guide.kind, 'crop');
        assert.equal(guide.approximate, false);
    }
});

check('guides lie inside the stage for every format and screen', () => {
    for (const format of FORMATS) {
        for (const [width, height] of VIEWPORTS) {
            const box = captureBox({ width, height }, format, { reservedTop: 56 });
            for (const guide of guideRects(format, box.cssWidth, box.cssHeight)) {
                const label = `${format.id} ${width}×${height} ${guide.id}`;
                assert.ok(guide.width > 0 && guide.height > 0, `${label}: not empty`);
                assert.ok(guide.x >= -EPS && guide.y >= -EPS, `${label}: top left`);
                assert.ok(guide.x + guide.width <= box.cssWidth + EPS, `${label}: right`);
                assert.ok(guide.y + guide.height <= box.cssHeight + EPS, `${label}: bottom`);
            }
        }
    }
    assert.deepEqual(guideRects(story, Number.NaN, -1).map((g) => [g.width, g.height]), [[0, 0], [0, 0], [0, 0], [0, 0]]);
});

check('file names: padok-igra-*, never the retired name', () => {
    assert.equal(captureFileName(story, 'photo'), 'padok-igra-9x16.jpg');
    assert.equal(captureFileName(feed, 'photo'), 'padok-igra-4x5.jpg');
    assert.equal(captureFileName(story, 'clip'), 'padok-igra-9x16.webm');
    assert.equal(captureFileName(story, 'clip', 'video/webm;codecs=vp9'), 'padok-igra-9x16.webm');
    assert.equal(captureFileName(feed, 'clip', 'video/mp4'), 'padok-igra-4x5.mp4');
    assert.equal(captureFileName(story, 'clip', 'video/mp4;codecs=avc1.640028,mp4a.40.2'), 'padok-igra-9x16.mp4', 'the W4.8 type');
});

check('the replay camera picker: chase on the portrait preset, T-cam, pod, TV, heli (W4.13)', () => {
    assert.deepEqual(CAPTURE_CAMERAS.map((camera) => camera.id), ['chase-portrait', 'tcam', 'pod', 'tv', 'heli']);
    assert.deepEqual(CAPTURE_CAMERAS.map((camera) => camera.label), ['Чейс', 'Т-камера', 'Колело', 'ТВ', 'Хеликоптер']);
    assert.ok(Object.isFrozen(CAPTURE_CAMERAS));
    assert.doesNotMatch(CAPTURE_CAMERAS.map((camera) => camera.label).join(' '), /F1|Formula|Формула/);
});

check('the capture panel: the camera picker (only the given ids), the burn-in switch, the OBS line', () => {
    const panel = readFileSync(new URL('../../resources/js/Components/Game/GameCapturePanel.vue', import.meta.url), 'utf8');
    assert.match(panel, /import \{ CAPTURE_CAMERAS, [^}]*\} from '@\/game\/creativeCapture\.js';/);
    assert.match(panel, /defineEmits\(\['select-format', 'toggle-guides', 'photo', 'clip', 'exit', 'camera', 'burn-in'\]\)/);
    assert.match(panel, /cameras: \{ type: Array, default: \(\) => \[\] \}/, 'no cameras given: no picker');
    assert.match(panel, /CAPTURE_CAMERAS\.filter\(\(option\) => props\.cameras\.includes\(option\.id\)\)/);
    assert.match(panel, /<div v-if="cameraOptions\.length" [^>]*role="group" aria-label="Камера">/);
    assert.match(panel, /@click="\$emit\('camera', option\.id\)"/);
    assert.match(panel, /burnIn: \{ type: Boolean, default: true \}/);
    assert.match(panel, /:aria-pressed="String\(burnIn\)"\s+:disabled="busy !== null"[\s\S]*?@click="\$emit\('burn-in', !burnIn\)"\s*>\s*Надписи\s*</);
    // GamePageTest pins these three; the OBS line stays whatever the clip container is.
    for (const text of ['Помощни линии', 'Изход (K)', 'Изключи линиите за OBS.']) {
        assert.ok(panel.includes(text), text);
    }
});

/**
 * Every exactness check above assumes Game.renderScale = 1. Game's resolution
 * governor lowers renderScale even with quality.adaptive off, so the page has
 * to pin the resolution while it captures: Game.setResolutionPinned() (the
 * INT stage wires it; Game.js and Index.vue are not this package's files).
 * The check is enforced as soon as either side has the call; until then it is
 * reported as PENDING instead of failing a stage that cannot fix it.
 */
check('capture pins the render resolution (Game.setResolutionPinned, wired by the page)', () => {
    const game = readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8');
    // The page is Index.vue and GameStage.vue (step 7 W5.6), read as one.
    const page = ['Pages/Game/Index.vue', 'Components/Game/GameStage.vue']
        .map((file) => readFileSync(new URL(`../../resources/js/${file}`, import.meta.url), 'utf8'))
        .join('\n');
    const gameHasPin = /\n\s{4}setResolutionPinned\(/.test(game);
    const pageUsesPin = /setResolutionPinned\??\.?\(/.test(page);
    if (!gameHasPin && !pageUsesPin) {
        console.log('  INT: Game.setResolutionPinned is not wired yet; the governor can still drop the canvas below 1080 px mid-shot');
        return PENDING;
    }

    assert.ok(gameHasPin, 'Game.js defines setResolutionPinned(pinned)');
    assert.match(game, /this\.resolutionPinned = false;/, 'the constructor starts unpinned');
    const method = /\n\s{4}setResolutionPinned\(\w+\) \{([\s\S]*?)\n\s{4}\}\n/.exec(game)?.[1] ?? '';
    assert.match(method, /this\.renderScale = 1;/, 'pinning resets renderScale to 1');
    assert.match(method, /this\.#applyRenderScale\(\);/, 'and applies it to the renderer');
    assert.match(
        game,
        /#governResolution\(rawDt\) \{\s*if \(this\.resolutionPinned\) \{\s*return;\s*\}/,
        '#governResolution does nothing while pinned (its first statement)',
    );

    const body = (name) => new RegExp(`const ${name} = (?:async )?\\(\\) => \\{([\\s\\S]*?)\\n\\};`).exec(page)?.[1] ?? '';
    const layout = body('layoutCapture');
    const pinAt = layout.search(/setResolutionPinned\??\.?\(true\)/);
    assert.ok(pinAt >= 0, 'layoutCapture pins the resolution');
    assert.ok(pinAt < layout.indexOf('applyQuality(instance)'), 'before the capture DPR is applied');
    assert.match(body('exitCapture'), /setResolutionPinned\??\.?\(false\)/, 'exitCapture gives the governor back');
});

check('page-only and import-free', () => {
    const source = readFileSync(new URL('../../resources/js/game/creativeCapture.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /^\s*import\s/m, 'no static import');
    assert.doesNotMatch(source, /\bimport\s*\(/, 'no dynamic import');
    assert.doesNotMatch(source, /\b(?:window|document|navigator)\./, 'no browser globals at all: pure geometry');
    assert.doesNotMatch(source, /hronometar|Хронометър|Симулатор|\bF1\b/);
});

console.log(`Creative capture: ${checks} checks passed${pending > 0 ? `, ${pending} pending (INT wiring)` : ''}.`);
