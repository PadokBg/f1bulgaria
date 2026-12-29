/**
 * The QA-3 flash meter (living cockpit plan v2 §10, X14): photosensitivity
 * checks on a stream of RGBA frames. Pure and DOM-free, so the browser
 * harness (flash-audit.mjs) and a Node self-check run the same code.
 *
 * Definitions (WCAG 2.2 "general flash and red flash thresholds"):
 * - Relative luminance L from linearised sRGB (0.2126 R + 0.7152 G + 0.0722 B).
 * - A transition is a change of L by at least `luminanceStep` (10% of the
 *   maximum) against the extreme since the pixel's previous transition, with
 *   the darker side below `darkerBelow` (0.8). Opposing transitions only: a
 *   slow ramp in one direction is one transition, however long.
 * - A flash is a pair of opposing transitions. "More than 3 flashes in any
 *   one second" is 7 or more transitions whose times lie within 1 s.
 * - Red: a saturated red (R / (R + G + B) ≥ 0.8, linear) at either end of a
 *   change of at least 20 in max(0, R − G − B) × 320.
 *
 * Three readings per capture:
 * - pixel: per 0.2W × 0.2W window (stride 0.05W), how many pixels flash more
 *   than 3 times in some second. The plan's rule: fewer than 0.01·W² (a
 *   quarter of the window). Moving content flashes pixels too (a kerb
 *   passing under one pixel), so this reading is conservative.
 * - area: a window "transitions" when at least 0.01·W² of its pixels made a
 *   same-direction transition within `concurrentFrames` frames (the flash
 *   is concurrent over a quarter of the field, as WCAG and the broadcast
 *   analysers measure it); more than 3 such flashes in a second fails.
 *   A pixel counts toward the direction of its latest transition only.
 *   When both directions reach the area at once, the content moves (a
 *   scrolling pattern) and the field does not flash: nothing is recorded.
 *   Before step 7 W2 fix 2 a pixel counted toward both directions it took
 *   inside the span. That hid a field flashing in step with a half-period
 *   under 2 frames (above 7.5 Hz at 30 fps, above 15 Hz at 60 fps): such a
 *   blink read under its rate, down to 1.
 * - red: the same two readings on the red channel rule; the report also
 *   lists every red pixel that flashes more than 3 times a second at all.
 *
 * Per pixel and per window the meter keeps the frames of the transitions in
 * the last second: a ring of ceil(fps) + 1 entries, since one makes at most
 * one transition a frame. So no reading is capped (step 7 W2: a ring of 8
 * capped every reading at 8, and "8 → 8" proved nothing). Memory is about
 * 8 · fps + 30 bytes per analysed pixel (about 520 B at 60 fps).
 */

/** The thresholds (fractions of the analysed frame's width W). */
export const FLASH_RULES = Object.freeze({
    luminanceStep: 0.1,
    darkerBelow: 0.8,
    windowShare: 0.2,
    windowStride: 0.05,
    areaShare: 0.01,
    /** More than this many flashes (pairs) in a second fails. */
    maxFlashesPerSecond: 3,
    /** Same-direction pixel transitions this many frames apart are one concurrent flash edge. */
    concurrentFrames: 3,
    redSaturation: 0.8,
    redStep: 20,
    redScale: 320,
});

/** sRGB byte → linear, 0..1. */
const LINEAR = (() => {
    const table = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
        const c = i / 255;
        table[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }
    return table;
})();

/**
 * The analysis windows of a frame: [x, y, w, h] every `windowStride`·W, each
 * `windowShare`·W square (clipped to the frame), and the area limit in pixels.
 *
 * @param {number} width
 * @param {number} height
 * @param {typeof FLASH_RULES} [rules]
 * @returns {{windows: number[][], side: number, areaPx: number, failAt: number}}
 */
export function flashWindows(width, height, rules = FLASH_RULES) {
    const side = Math.max(1, Math.round(width * rules.windowShare));
    const stride = Math.max(1, Math.round(width * rules.windowStride));
    const areaPx = Math.max(1, Math.round(rules.areaShare * width * width));
    const windows = [];
    for (let y = 0; y + side <= height || (y === 0 && side > height); y += stride) {
        for (let x = 0; x + side <= width; x += stride) {
            windows.push([x, y, Math.min(side, width - x), Math.min(side, height - y)]);
        }
        if (side > height) {
            break;
        }
    }
    return { windows, side, areaPx, failAt: 2 * rules.maxFlashesPerSecond + 1 };
}

/**
 * The pixel reading of per-pixel transition counts: how many pixels reach
 * `threshold` transitions in a second, in total and in the worst window,
 * against the area limit. Also used on a difference of two captures.
 *
 * @param {ArrayLike<number>} values  Per pixel: the most transitions in any second
 * @param {number} threshold
 * @param {number} width
 * @param {number} height
 * @param {typeof FLASH_RULES} [rules]
 * @returns {{pixels: number, worstWindowPixels: number, worstWindowShare: number, worstWindow: number[]|null, bbox: number[]|null, pass: boolean}}
 */
export function maskReading(values, threshold, width, height, rules = FLASH_RULES) {
    const { windows, areaPx } = flashWindows(width, height, rules);
    const W1 = width + 1;
    const integral = new Int32Array(W1 * (height + 1));
    let total = 0;
    let x0 = width;
    let y0 = height;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < height; y++) {
        let row = 0;
        for (let x = 0; x < width; x++) {
            const on = values[y * width + x] >= threshold ? 1 : 0;
            row += on;
            integral[(y + 1) * W1 + (x + 1)] = integral[y * W1 + (x + 1)] + row;
            if (on) {
                total++;
                x0 = Math.min(x0, x);
                y0 = Math.min(y0, y);
                x1 = Math.max(x1, x);
                y1 = Math.max(y1, y);
            }
        }
    }
    let worst = 0;
    let worstWindow = null;
    for (const window of windows) {
        const [x, y, w, h] = window;
        const n = integral[(y + h) * W1 + (x + w)] - integral[y * W1 + (x + w)] - integral[(y + h) * W1 + x] + integral[y * W1 + x];
        if (n > worst) {
            worst = n;
            worstWindow = window;
        }
    }
    return {
        pixels: total,
        worstWindowPixels: worst,
        worstWindowShare: +(worst / areaPx).toFixed(3),
        worstWindow,
        bbox: total > 0 ? [x0, y0, x1, y1] : null,
        pass: worst < areaPx,
    };
}

/**
 * @param {{width: number, height: number, fps: number, rules?: typeof FLASH_RULES}} options
 */
export function createFlashMeter({ width, height, fps, rules = FLASH_RULES }) {
    const count = width * height;
    const { windows, side, areaPx, failAt } = flashWindows(width, height, rules);
    // A second's worth of frames: no reading is capped.
    const RING = Math.max(8, Math.ceil(fps) + 1);

    // Per pixel: luminance hysteresis and the red rule's, the frames of each one's transitions in the last second.
    // Before a pixel's first transition both extremes are kept (lo, hi); after
    // it, ref is the extreme in the direction of the last transition.
    const ref = new Float32Array(count);
    const lo = new Float32Array(count);
    const hi = new Float32Array(count);
    const dir = new Int8Array(count);
    const times = new Int32Array(count * RING);
    const seen = new Uint32Array(count);
    const most = new Uint8Array(count);
    const lastUp = new Int32Array(count).fill(-1000);
    const lastDown = new Int32Array(count).fill(-1000);
    const redRef = new Float32Array(count);
    const redRefSaturated = new Uint8Array(count);
    const redLo = new Float32Array(count);
    const redLoSaturated = new Uint8Array(count);
    const redHi = new Float32Array(count);
    const redHiSaturated = new Uint8Array(count);
    const redDir = new Int8Array(count);
    const redTimes = new Int32Array(count * RING);
    const redSeen = new Uint32Array(count);
    const redMost = new Uint8Array(count);
    const redUp = new Int32Array(count).fill(-1000);
    const redDown = new Int32Array(count).fill(-1000);

    // Per window: the concurrent-area events.
    const W = windows.length;
    const winDir = new Int8Array(W);
    const winTimes = new Int32Array(W * RING);
    const winSeen = new Uint32Array(W);
    const winMost = new Uint8Array(W);
    const redWinDir = new Int8Array(W);
    const redWinTimes = new Int32Array(W * RING);
    const redWinSeen = new Uint32Array(W);
    const redWinMost = new Uint8Array(W);
    const integral = new Int32Array((width + 1) * (height + 1));

    let frame = 0;

    /**
     * Records a transition at frame f in slot i of a ring set; returns the
     * transitions within the last second (less than fps frames before it),
     * counted newest first: the frames are in order, so the first one a
     * second old ends the count.
     */
    function record(ringTimes, ringSeen, i, f) {
        const n = ringSeen[i];
        ringTimes[i * RING + (n % RING)] = f;
        ringSeen[i] = n + 1;
        const stored = Math.min(n + 1, RING);
        let within = 0;
        for (let k = 0; k < stored && f - ringTimes[i * RING + ((n - k) % RING)] < fps; k++) {
            within++;
        }
        return Math.min(within, 255);
    }

    /** Sum of a 0/1 map over a window through the integral image the caller filled. */
    function windowSum(x, y, w, h) {
        const W1 = width + 1;
        return integral[(y + h) * W1 + (x + w)] - integral[y * W1 + (x + w)] - integral[(y + h) * W1 + x] + integral[y * W1 + x];
    }

    /**
     * Fills the integral image of "the pixel's latest transition went this
     * way (`lastFrames`, not `otherFrames`) and lies within the concurrency
     * frames".
     */
    function fillIntegral(lastFrames, otherFrames) {
        const W1 = width + 1;
        const since = frame - rules.concurrentFrames + 1;
        for (let y = 0; y < height; y++) {
            let row = 0;
            for (let x = 0; x < width; x++) {
                const i = y * width + x;
                row += lastFrames[i] >= since && lastFrames[i] > otherFrames[i] ? 1 : 0;
                integral[(y + 1) * W1 + (x + 1)] = integral[y * W1 + (x + 1)] + row;
            }
        }
    }

    function windowEvents(up, down, dirs, ringTimes, ringSeen, mostArray, t) {
        fillIntegral(up, down);
        const ups = new Uint8Array(W);
        for (let w = 0; w < W; w++) {
            const [x, y, ww, wh] = windows[w];
            ups[w] = windowSum(x, y, ww, wh) >= areaPx ? 1 : 0;
        }
        fillIntegral(down, up);
        for (let w = 0; w < W; w++) {
            const [x, y, ww, wh] = windows[w];
            const isDown = windowSum(x, y, ww, wh) >= areaPx;
            const isUp = ups[w] === 1;
            // Both at once is a moving pattern, not a flash of the field.
            const event = isUp && !isDown ? 1 : isDown && !isUp ? -1 : 0;
            if (event !== 0 && event !== dirs[w]) {
                dirs[w] = event;
                const within = record(ringTimes, ringSeen, w, t);
                if (within > mostArray[w]) {
                    mostArray[w] = within;
                }
            }
        }
    }

    return {
        width,
        height,
        windows,
        areaPx,

        /**
         * One frame, top row first (a canvas getImageData), RGBA bytes.
         *
         * @param {Uint8ClampedArray|Uint8Array} rgba
         */
        addFrame(rgba) {
            // Transitions are recorded by frame number (record).
            const t = frame;
            const step = rules.luminanceStep;
            const darker = rules.darkerBelow;
            const redStep = rules.redStep;
            const redScale = rules.redScale;
            const saturation = rules.redSaturation;
            for (let i = 0, p = 0; i < count; i++, p += 4) {
                const r = LINEAR[rgba[p]];
                const g = LINEAR[rgba[p + 1]];
                const b = LINEAR[rgba[p + 2]];
                const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                const sum = r + g + b;
                const saturated = sum > 0 && r / sum >= saturation ? 1 : 0;
                const V = r - g - b > 0 ? (r - g - b) * redScale : 0;
                if (frame === 0) {
                    lo[i] = L;
                    hi[i] = L;
                    redLo[i] = V;
                    redHi[i] = V;
                    redLoSaturated[i] = saturated;
                    redHiSaturated[i] = saturated;
                    continue;
                }
                // General luminance. `moved` is the direction of a transition this frame.
                let moved = 0;
                const d = dir[i];
                if (d === 0) {
                    if (L - lo[i] >= step && lo[i] < darker) {
                        moved = 1;
                    } else if (hi[i] - L >= step && L < darker) {
                        moved = -1;
                    } else {
                        lo[i] = L < lo[i] ? L : lo[i];
                        hi[i] = L > hi[i] ? L : hi[i];
                    }
                } else if (d > 0) {
                    if (ref[i] - L >= step && L < darker) {
                        moved = -1;
                    } else if (L > ref[i]) {
                        ref[i] = L;
                    }
                } else if (L - ref[i] >= step && ref[i] < darker) {
                    moved = 1;
                } else if (L < ref[i]) {
                    ref[i] = L;
                }
                if (moved !== 0) {
                    dir[i] = moved;
                    ref[i] = L;
                    if (moved > 0) {
                        lastUp[i] = frame;
                    } else {
                        lastDown[i] = frame;
                    }
                    const within = record(times, seen, i, t);
                    if (within > most[i]) {
                        most[i] = within;
                    }
                }
                // Red: the same hysteresis on (R − G − B) × 320, a saturated red at either end.
                let redMoved = 0;
                const rd = redDir[i];
                if (rd === 0) {
                    if (V - redLo[i] >= redStep && (saturated || redLoSaturated[i])) {
                        redMoved = 1;
                    } else if (redHi[i] - V >= redStep && (saturated || redHiSaturated[i])) {
                        redMoved = -1;
                    } else {
                        if (V < redLo[i]) {
                            redLo[i] = V;
                            redLoSaturated[i] = saturated;
                        }
                        if (V > redHi[i]) {
                            redHi[i] = V;
                            redHiSaturated[i] = saturated;
                        }
                    }
                } else if (rd > 0) {
                    if (redRef[i] - V >= redStep && (saturated || redRefSaturated[i])) {
                        redMoved = -1;
                    } else if (V > redRef[i]) {
                        redRef[i] = V;
                        redRefSaturated[i] = saturated;
                    }
                } else if (V - redRef[i] >= redStep && (saturated || redRefSaturated[i])) {
                    redMoved = 1;
                } else if (V < redRef[i]) {
                    redRef[i] = V;
                    redRefSaturated[i] = saturated;
                }
                if (redMoved !== 0) {
                    redDir[i] = redMoved;
                    redRef[i] = V;
                    redRefSaturated[i] = saturated;
                    if (redMoved > 0) {
                        redUp[i] = frame;
                    } else {
                        redDown[i] = frame;
                    }
                    const within = record(redTimes, redSeen, i, t);
                    if (within > redMost[i]) {
                        redMost[i] = within;
                    }
                }
            }
            if (frame > 0) {
                windowEvents(lastUp, lastDown, winDir, winTimes, winSeen, winMost, t);
                windowEvents(redUp, redDown, redWinDir, redWinTimes, redWinSeen, redWinMost, t);
            }
            frame++;
        },

        /**
         * The verdict and the numbers behind it.
         *
         * @returns {object}
         */
        result() {
            const pixelReading = (mostArray, threshold) => maskReading(mostArray, threshold, width, height, rules);
            const areaReading = (mostArray) => {
                let worst = 0;
                let worstWindow = null;
                for (let w = 0; w < W; w++) {
                    if (mostArray[w] > worst) {
                        worst = mostArray[w];
                        worstWindow = windows[w];
                    }
                }
                return { maxTransitionsPerSecond: worst, worstWindow, pass: worst < failAt };
            };
            const pixel = pixelReading(most, failAt);
            const pixelLiteral = pixelReading(most, rules.maxFlashesPerSecond + 1);
            const area = areaReading(winMost);
            const redPixel = pixelReading(redMost, failAt);
            const redArea = areaReading(redWinMost);

            return {
                frames: frame,
                seconds: +(frame / fps).toFixed(3),
                size: [width, height],
                areaPx,
                windowSide: side,
                windows: W,
                pixel,
                pixelTransitionsOver3: pixelLiteral,
                area,
                redPixel,
                redArea,
                pass: pixel.pass && area.pass && redPixel.pass && redArea.pass,
            };
        },

        /**
         * Per pixel, the most transitions (general, red) in any one second so
         * far (bytes: exact up to 255, i.e. up to 254 fps): copies, for a
         * difference against another capture.
         *
         * @returns {{general: Uint8Array, red: Uint8Array}}
         */
        counts() {
            return { general: most.slice(), red: redMost.slice() };
        },

        /**
         * Per pixel: 0 steady, 1 more than 3 transitions in a second, 2 more
         * than 3 flashes, 3 a red pixel with more than 3 red flashes.
         *
         * @returns {Uint8Array}
         */
        classes() {
            const out = new Uint8Array(count);
            for (let i = 0; i < count; i++) {
                out[i] = redMost[i] >= failAt ? 3 : most[i] >= failAt ? 2 : most[i] > rules.maxFlashesPerSecond ? 1 : 0;
            }
            return out;
        },
    };
}
