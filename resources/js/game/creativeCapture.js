/**
 * Geometry of the admin creative capture mode („Кадър за реклама“): the
 * frame formats, where the game stage goes on screen, the render DPR that
 * makes the canvas exactly 1080 px wide, and the safe-zone guides; plus the
 * replay cameras its picker offers.
 *
 * Pure and import-free, page-only: GameCapturePanel.vue / Game/Index.vue use
 * it, Game.js never imports it (see vite.config.js PAGE_SHARED_GAME_MODULES).
 *
 * How the numbers reach the canvas: Game.resize() sizes the renderer to the
 * canvas' clientWidth × clientHeight (layout pixels, which CSS transforms do
 * not change), and three.js sets canvas.width = Math.floor(cssWidth ×
 * pixelRatio), where pixelRatio = Game.baseDpr × Game.renderScale and
 * Game.setQuality({dpr}) sets baseDpr = clamp(dpr, 0.5, 3). So the stage is
 * laid out at an exact 9:16 or 4:5 size wide enough for the DPR cap, and,
 * when that is bigger than the window (a phone), shrunk on screen with a CSS
 * transform only. The backing store stays 1080 wide either way.
 */

/**
 * @typedef {object} CaptureFormat
 * @property {'story'|'feed'} id
 * @property {string} label Button text
 * @property {number} width Output pixels
 * @property {number} height
 * @property {[number, number]} ratio The reduced aspect, width:height
 * @property {string} suffix File name suffix
 */

/** @type {Readonly<Record<'story'|'feed', Readonly<CaptureFormat>>>} */
export const CAPTURE_FORMATS = Object.freeze({
    story: Object.freeze({ id: 'story', label: '9:16', width: 1080, height: 1920, ratio: Object.freeze([9, 16]), suffix: '9x16' }),
    feed: Object.freeze({ id: 'feed', label: '4:5', width: 1080, height: 1350, ratio: Object.freeze([4, 5]), suffix: '4x5' }),
});

export const CAPTURE_CLIP_SECONDS = 15;

/**
 * The capture panel's replay cameras (W4.13), in the picker's order. The page
 * passes the ids its game can film and maps a pick to the game: the chase
 * framed for the format (setCaptureFraming with its id: closer in 'story', the
 * live chase in 'feed'), the director's forced T-cam, pod and heli shots, or
 * the director.
 */
export const CAPTURE_CAMERAS = Object.freeze([
    { id: 'chase-portrait', label: 'Чейс' },
    { id: 'tcam', label: 'Т-камера' },
    { id: 'pod', label: 'Колело' },
    { id: 'tv', label: 'ТВ' },
    { id: 'heli', label: 'Хеликоптер' },
]);

/** Game.setQuality() clamps baseDpr to [0.5, 3]. */
export const CAPTURE_MAX_DPR = 3;

/**
 * Game.js clampLowPowerQuality() caps quality.dpr at 1.5 on phones and weak
 * hardware; pass it as maxDpr when instance.lowPower is true.
 */
export const CAPTURE_LOW_POWER_MAX_DPR = 1.5;

/**
 * Stories chrome in 1080×1920 pixels: the progress bar and avatar on top,
 * the reply bar and link sticker at the bottom. The same bands as
 * shareCard.js STORY_SAFE_TOP and STORY_HEIGHT − STORY_SAFE_BOTTOM, copied
 * so this module stays import-free; the selftest pins them.
 */
export const STORIES_CHROME_TOP = 250;
export const STORIES_CHROME_BOTTOM = 300;

/**
 * The Reels caption and action buttons, as fractions of the frame.
 * APPROXIMATE and unverified: check Meta's current templates before a paid
 * run.
 */
export const REELS_OVERLAY_BOTTOM = 0.35;
export const REELS_OVERLAY_RIGHT = 0.12;

/**
 * @param {string|null|undefined} id
 * @returns {Readonly<CaptureFormat>} The story format for an unknown id
 */
export function captureFormat(id) {
    return CAPTURE_FORMATS[id] ?? CAPTURE_FORMATS.story;
}

/**
 * The quality DPR for a capture stage `cssWidth` layout pixels wide:
 * clamp(format.width / cssWidth, 1, maxDpr), plus half a device pixel of
 * headroom. The headroom matters: three.js floors cssHeight × dpr, and on a
 * 1440×900 laptop the 468×832 stage gives 832 × (1080 / 468) =
 * 1919.9999999999998, a 1080×1919 canvas. With it the floor lands exactly on
 * format.width, and on format.height for any exact 9:16 or 4:5 stage (the
 * extra 0.5 × height / width stays under a pixel).
 *
 * @param {number} cssWidth
 * @param {CaptureFormat} format
 * @param {{maxDpr?: number}} [options] maxDpr is clamped to [1, 3]: above 3
 *        Game.setQuality() would clamp the DPR and the canvas would come out
 *        narrower than asked
 * @returns {number}
 */
export function captureDpr(cssWidth, format, { maxDpr = CAPTURE_MAX_DPR } = {}) {
    const cap = dprCap(maxDpr);
    if (!(cssWidth > 0) || !Number.isFinite(cssWidth)) {
        return cap;
    }

    return clamp((format.width + 0.5) / cssWidth, 1, cap);
}

/**
 * The canvas size three.js gives a stage: WebGLRenderer.setSize() floors
 * cssWidth × pixelRatio.
 *
 * @param {number} cssWidth
 * @param {number} cssHeight
 * @param {number} pixelRatio Game.baseDpr × Game.renderScale
 * @returns {{width: number, height: number}}
 */
export function backingSize(cssWidth, cssHeight, pixelRatio) {
    return { width: Math.floor(cssWidth * pixelRatio), height: Math.floor(cssHeight * pixelRatio) };
}

/**
 * Where the capture stage goes.
 *
 * The layout size (`cssWidth` × `cssHeight`) is an exact multiple of the
 * format's ratio, at most format.width wide (so the DPR never drops below 1)
 * and at least format.width / maxDpr wide (so the DPR cap still reaches
 * 1080). It is the largest such size that fits the free space. When even the
 * smallest does not fit (a phone), `scale` < 1 shrinks it on screen; lay the
 * stage out at cssWidth × cssHeight and apply transform: scale(scale) with
 * transform-origin 0 0 (captureStageStyle()).
 *
 * @param {{width: number, height: number}} viewport Window size in CSS pixels
 * @param {CaptureFormat} format
 * @param {{reservedTop?: number, reservedBottom?: number, maxDpr?: number}} [options]
 *        reservedTop/Bottom: space kept free for the toolbar; maxDpr: the
 *        highest DPR Game will accept (CAPTURE_MAX_DPR, or
 *        CAPTURE_LOW_POWER_MAX_DPR), clamped to [1, 3] like captureDpr()
 * @returns {{
 *     cssWidth: number, cssHeight: number, left: number, top: number,
 *     scale: number, visualWidth: number, visualHeight: number,
 *     dpr: number, backingWidth: number, backingHeight: number, exact: boolean,
 * }}
 */
export function captureBox(viewport, format, { reservedTop = 0, reservedBottom = 0, maxDpr = CAPTURE_MAX_DPR } = {}) {
    const [unitWidth, unitHeight] = format.ratio;
    const top = Math.max(0, finite(reservedTop, 0));
    const availableWidth = Math.max(0, finite(viewport?.width, 0));
    const availableHeight = Math.max(0, finite(viewport?.height, 0) - top - Math.max(0, finite(reservedBottom, 0)));
    const cap = dprCap(maxDpr);

    const smallest = Math.ceil(format.width / cap / unitWidth - 1e-9);
    const largest = Math.floor(format.width / unitWidth);
    const fitting = Math.floor(Math.min(availableWidth / unitWidth, availableHeight / unitHeight));
    let unit = clamp(fitting, smallest, largest);

    // On the smallest stage the DPR can be the cap itself, without the
    // half-pixel headroom, and the floor can land one pixel short when the
    // cap is a computed value: 4.8 / 3 (1.5999999999999999 in JavaScript)
    // gives the 675×1200 stage 1080×1919, and 2.9999999999999996 gives the
    // 360×640 one 1079×1919. One size up has the headroom again. The
    // selftest reaches this branch.
    const isShort = (u) => {
        const size = backingSize(unitWidth * u, unitHeight * u, captureDpr(unitWidth * u, format, { maxDpr: cap }));

        return size.width < format.width || size.height < format.height;
    };
    while (unit < largest && isShort(unit)) {
        unit++;
    }

    const cssWidth = unitWidth * unit;
    const cssHeight = unitHeight * unit;
    const scale = Math.min(1, availableWidth / cssWidth, availableHeight / cssHeight);
    const visualWidth = cssWidth * scale;
    const visualHeight = cssHeight * scale;
    const dpr = captureDpr(cssWidth, format, { maxDpr: cap });
    const backing = backingSize(cssWidth, cssHeight, dpr);

    return {
        cssWidth,
        cssHeight,
        left: (availableWidth - visualWidth) / 2,
        top: top + (availableHeight - visualHeight) / 2,
        scale,
        visualWidth,
        visualHeight,
        dpr,
        backingWidth: backing.width,
        backingHeight: backing.height,
        exact: backing.width === format.width && backing.height === format.height,
    };
}

/**
 * The stage's inline style for a captureBox(), ready for Vue's :style.
 *
 * @param {ReturnType<typeof captureBox>} box
 * @returns {Record<string, string>}
 */
export function captureStageStyle(box) {
    return {
        position: 'fixed',
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${box.cssWidth}px`,
        height: `${box.cssHeight}px`,
        transform: box.scale < 1 ? `scale(${box.scale})` : 'none',
        transformOrigin: '0 0',
    };
}

/**
 * @typedef {object} GuideRect
 * @property {string} id
 * @property {'chrome'|'overlay'|'crop'} kind chrome and overlay: shade the
 *           area (the platform covers it); crop: outline it (what a crop keeps)
 * @property {string} label
 * @property {number} x Layout pixels of the stage, origin top left
 * @property {number} y
 * @property {number} width
 * @property {number} height
 * @property {boolean} approximate
 */

/**
 * The safe-zone guides of a format, in the stage's layout pixels (the same
 * space as cssWidth × cssHeight; guides placed inside the scaled stage scale
 * with it). They are DOM overlays, so capturePhoto() and recordClip() never
 * contain them; OBS region capture does.
 *
 * - story: the Stories chrome top and bottom, and the approximate Reels
 *   overlay (bottom 35 %, right 12 %);
 * - feed: the centred 1:1 crop and the 3:4 crop of the profile grid.
 *
 * @param {CaptureFormat} format
 * @param {number} cssWidth
 * @param {number} cssHeight
 * @returns {Array<GuideRect>}
 */
export function guideRects(format, cssWidth, cssHeight) {
    const w = Math.max(0, finite(cssWidth, 0));
    const h = Math.max(0, finite(cssHeight, 0));

    if (format.id === 'feed') {
        return [
            { id: 'crop-1x1', kind: 'crop', label: '1:1', ...centredCrop(w, h, 1, 1), approximate: false },
            { id: 'crop-3x4', kind: 'crop', label: '3:4 (решетка на профила)', ...centredCrop(w, h, 3, 4), approximate: false },
        ];
    }

    const top = (h * STORIES_CHROME_TOP) / format.height;
    const bottom = (h * STORIES_CHROME_BOTTOM) / format.height;
    const reelsBottom = h * REELS_OVERLAY_BOTTOM;
    const reelsRight = w * REELS_OVERLAY_RIGHT;

    return [
        { id: 'stories-top', kind: 'chrome', label: 'Stories: горна лента', x: 0, y: 0, width: w, height: top, approximate: false },
        { id: 'stories-bottom', kind: 'chrome', label: 'Stories: долна лента', x: 0, y: h - bottom, width: w, height: bottom, approximate: false },
        { id: 'reels-bottom', kind: 'overlay', label: 'Reels: надпис (приблизително)', x: 0, y: h - reelsBottom, width: w, height: reelsBottom, approximate: true },
        { id: 'reels-right', kind: 'overlay', label: 'Reels: бутони (приблизително)', x: w - reelsRight, y: 0, width: reelsRight, height: h, approximate: true },
    ];
}

/**
 * „padok-igra-9x16.jpg" for a photo, „padok-igra-9x16.webm" (or .mp4) for a
 * clip, by the blob's MIME type.
 *
 * @param {CaptureFormat} format
 * @param {'photo'|'clip'} kind
 * @param {string|null} [mimeType]
 * @returns {string}
 */
export function captureFileName(format, kind, mimeType = null) {
    if (kind === 'clip') {
        return `padok-igra-${format.suffix}.${/mp4/i.test(mimeType ?? '') ? 'mp4' : 'webm'}`;
    }

    return `padok-igra-${format.suffix}.jpg`;
}

/** The largest centred rect of ratio rw:rh inside w × h. */
function centredCrop(w, h, rw, rh) {
    const width = Math.min(w, (h * rw) / rh);
    const height = Math.min(h, (w * rh) / rw);

    return { x: (w - width) / 2, y: (h - height) / 2, width, height };
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

/** A usable DPR cap: [1, CAPTURE_MAX_DPR], the default when it is not a number. */
function dprCap(maxDpr) {
    return clamp(finite(maxDpr, CAPTURE_MAX_DPR), 1, CAPTURE_MAX_DPR);
}

function finite(value, fallback) {
    return Number.isFinite(value) ? value : fallback;
}
