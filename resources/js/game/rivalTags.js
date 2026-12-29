import { PADOK_CAR_BOOT } from './carBoot.generated.js';
import { effectiveDistance } from './carLod.js';

/**
 * Rival tags (car wave 4, plan W4-9 / W4-10; car spec errata E11): the
 * non-colour rival cue. A short „{place} {CODE}" tag above every rival in
 * the chase and TV views (the place on track and the bot's three-letter
 * code, „3 КОЛ"), so telling the rivals apart never rests on the livery
 * colours alone: the rivals' colour-vision floor of 11 (E11) holds only
 * with this cue. The 2 px accent in the rival's crown colour repeats the
 * livery and is never the only cue.
 *
 * A DOM overlay, not WebGL: crisp at any render scale (the phone governor
 * drops the WebGL resolution), no shader program on any tier (the rescue
 * tier R included). The layer is the page's (Index.vue): pointer-events
 * none, aria-hidden, hidden by the page during the ad capture, photos and
 * clips. Game hides the tags onboard (`update(camera, false)`), and on a
 * phone through the start lights (the grid's tags stacked into the lights
 * panel and under the minimap, step 6). In chase Game passes the followed
 * car (`update(camera, true, followed)`): a rival nearer to the camera than
 * it (by RIVAL_TAG_NEAR_MARGIN) is beside or behind the player, needs no
 * label, and its tag landed low on the screen, in the phone's pedals.
 *
 * Declutter: in a pack the tags would pile up (the phone grid start: the
 * farther tags sat under the nearer ones, unreadable). Each frame the tags
 * are taken nearest first. A tag whose pill would overlap a nearer placed
 * one stacks above it when its car is close (RIVAL_TAG_DECLUTTER.stackRange,
 * effective metres; at most stackLevels pill steps up, never off the
 * layer's top): two rivals side by side 20 m ahead are exactly when telling
 * them apart matters, and hiding one there left about a quarter of the near
 * rival-frames of a phone race without their cue (car wave 4 review).
 * Farther, or with no free step, it hides. A hidden tag comes back, and a
 * stacked one steps back down, only with a few pixels of clear space, and a
 * hidden tag ranks a little farther than its car, so two cars side by side
 * at almost the same distance do not trade the tag every frame. The pill's
 * size is an estimate (RIVAL_TAG_DECLUTTER, calibrated in Chrome on Exo 2):
 * no layout is read for it.
 *
 * Nothing is created per frame: one <span> per rival in setEntries, each
 * place's label and its estimated width there too, and the CSS position
 * strings cached per whole pixel (one short array per axis, as long as the
 * layer is wide / high), so once a pixel row and column have been seen a
 * moving tag allocates nothing, and a frame where no tag moved writes nothing
 * at all. x goes to the individual `translate` property, or to `left` where
 * the browser has no individual transforms (Chromium < 104, Safari < 14.1,
 * still inside the build's default target: a `translate` write is ignored
 * there and every tag would sit at x = 0). Numbers live in typed arrays: a
 * closure-captured `let` would box every double stored in it. No transitions
 * and no animations: a tag is either where its car is or hidden.
 */

/** Effective distance (m, carLod effectiveDistance against the LOD reference FOV) past which a tag hides. */
export const RIVAL_TAG_RANGE = Object.freeze({ desktop: 120, phone: 70 });

/** In chase, a rival this much (m) nearer to the camera than the followed car shows no tag. */
export const RIVAL_TAG_NEAR_MARGIN = 0.5;

/** How far above the car's top (descriptor bounds max y, body frame) the tag's anchor sits (m). */
export const RIVAL_TAG_LIFT = 0.25;

/** A car top for a rig without descriptor bounds (m, body frame): about P26's airbox. */
const FALLBACK_TOP = 1.0;

/**
 * The tag's look. Text on the pill: the pill's background is 85 % opaque, so
 * the contrast holds over any frame (the selftest computes it over white and
 * black; ≥ 4.5:1).
 */
export const RIVAL_TAG_STYLE = Object.freeze({
    text: '#f4f4f5',
    background: Object.freeze([9, 9, 11]),
    backgroundAlpha: 0.85,
    fontPx: Object.freeze({ desktop: 13, phone: 12 }),
    fontWeight: '800',
    fontFamily: '"Exo 2", Inter, ui-sans-serif, system-ui, sans-serif',
    accentPx: 2,
});

/** The rivals' palettes in opponent order (W4-10): opponent i wears regions.rivals[i % 5]. */
const RIVAL_PALETTES = PADOK_CAR_BOOT.regions.rivals;
const PALETTES = PADOK_CAR_BOOT.regions.palettes;

/**
 * The declutter's pill estimate and hysteresis. Width = chromePx + characters
 * × glyphEm × font px; height = font px × lineHeight + padYPx. Measured in
 * Chrome (Exo 2 800, tracking 0.04em): „N КОД" is 0.615–0.635 em per
 * character, so 0.66 errs a little wide (a tag hides a pixel or two early
 * rather than sit under its neighbour). chromePx: padding 5 + 6 and the 2 px
 * accent. revealGapPx: the clear space a hidden tag needs to come back (and
 * a stacked one to step back down). sticky: a hidden tag ranks this much
 * farther than its car. stackRange: effective metres (carLod) inside which a
 * blocked tag stacks instead of hiding; stackLevels: how many pill steps it
 * may climb; stackGapPx: the space between stacked pills.
 */
export const RIVAL_TAG_DECLUTTER = Object.freeze({
    glyphEm: 0.66,
    chromePx: 11 + RIVAL_TAG_STYLE.accentPx,
    lineHeight: 1.25,
    padYPx: 2,
    revealGapPx: 4,
    sticky: 1.15,
    stackRange: 30,
    stackLevels: 2,
    stackGapPx: 1,
});

/**
 * The estimated border-box width of a tag's pill (CSS px).
 *
 * @param {string} label  „3 КОЛ"
 * @param {number} fontPx
 * @returns {number}
 */
export function estimateTagWidth(label, fontPx) {
    return RIVAL_TAG_DECLUTTER.chromePx + String(label).length * RIVAL_TAG_DECLUTTER.glyphEm * fontPx;
}

/** Before the first frame: no position written yet. */
const UNSET = -0x7fffffff;

/** z-index strings for up to this many tags (nearer on top); more tags reuse the top value. */
const Z_STRINGS = Object.freeze(Array.from({ length: 33 }, (_, z) => String(z)));

/**
 * The three-letter driver code of a bot name: the surname's first three
 * letters, upper case („В. Колев" → „КОЛ").
 *
 * @param {string} name  „И. Фамилия"
 * @returns {string}
 */
export function rivalCode(name) {
    const words = String(name ?? '').trim().split(/\s+/);
    const surname = (words[words.length - 1] ?? '').replace(/[^\p{L}]/gu, '');
    return Array.from(surname).slice(0, 3).join('').toUpperCase();
}

/**
 * @typedef {object} RivalTagEntry
 * @property {object} rig  The rival's CarRig (car.js): `root` (its `visible` hides the tag), `body` (the anchor's
 *   frame), `descriptors.bounds.max` (the car's top) and `identity.key` (the palette, for the accent)
 * @property {string} code  The driver code (rivalCode)
 */

/**
 * @typedef {object} RivalTags
 * @property {(entries: RivalTagEntry[]) => void} setEntries  Replaces the tags (one span each; [] removes them)
 * @property {(index: number, place: number) => void} setPosition  The rival's place on track (1-based); writes the
 *   text only when it changed
 * @property {(on: boolean) => void} setReducedMotion  Marks the layer (data-reduced-motion); the tags never
 *   animate either way
 * @property {(camera: object, visible: boolean, followed?: object|null) => void} update  Per frame, after the rigs
 *   and the camera moved; followed (chase): the player's rig, whose distance from the camera culls nearer rivals
 * @property {() => void} dispose  Removes the spans and stops observing the layer
 */

/**
 * @param {{layer?: HTMLElement|null, lowPower?: boolean}} [options]
 *   layer: the page's overlay over the canvas (null: every call is a no-op); lowPower: the phone path (70 m, 12 px)
 * @returns {RivalTags}
 */
export function createRivalTags({ layer = null, lowPower = false } = {}) {
    const doc = layer?.ownerDocument ?? globalThis.document ?? null;
    const range = lowPower ? RIVAL_TAG_RANGE.phone : RIVAL_TAG_RANGE.desktop;
    const fontPx = lowPower ? RIVAL_TAG_STYLE.fontPx.phone : RIVAL_TAG_STYLE.fontPx.desktop;
    const [r, g, b] = RIVAL_TAG_STYLE.background;
    const background = `rgba(${r}, ${g}, ${b}, ${RIVAL_TAG_STYLE.backgroundAlpha})`;
    const pillHeight = fontPx * RIVAL_TAG_DECLUTTER.lineHeight + RIVAL_TAG_DECLUTTER.padYPx;
    // One stack step in whole pixels (the position strings are cached per pixel).
    const stackStep = Math.ceil(pillHeight) + RIVAL_TAG_DECLUTTER.stackGapPx;

    /**
     * @type {Array<{rig: object, code: string, span: HTMLElement, top: number, labels: string[],
     *   labelWidths: Float64Array}>}
     */
    let entries = [];
    let lastX = new Int32Array(0);
    let lastY = new Int32Array(0);
    let pixelX = new Int32Array(0);
    let pixelY = new Int32Array(0);
    let lastZ = new Int16Array(0);
    let places = new Int16Array(0);
    let shown = new Uint8Array(0);
    let visibleNow = new Uint8Array(0);
    let distances = new Float64Array(0);
    // The current label's estimated pill width; the declutter's per-frame marks (visited) and last
    // frame's result (cluttered = hidden by the declutter, not by culling; levels = how many stack
    // steps a shown tag climbed; placedY = the pill's bottom after the stack, what is written).
    let widths = new Float64Array(0);
    let visited = new Uint8Array(0);
    let cluttered = new Uint8Array(0);
    let levels = new Uint8Array(0);
    let placedY = new Int32Array(0);
    // [width, height] of the layer in CSS px; observed[0] = 1 once a ResizeObserver has reported it
    // (until then, and without one, update reads clientWidth / clientHeight).
    const size = new Float64Array(2);
    const observed = new Uint8Array(1);
    // [0]: the near cull (m from the camera; −1 off), per frame.
    const near = new Float64Array(1);
    /** CSS strings per whole pixel: x (`translate`, or `left`) and `transform` (y, plus the centring). */
    const xStrings = [];
    const yStrings = [];
    let observer = null;
    let disposed = layer === null || doc === null;
    let reducedMotion = false;
    // Individual transforms (`translate`) where the browser has them; `left` otherwise. Asked once.
    const individualTranslate = !disposed && 'translate' in doc.createElement('span').style;

    const readLayerSize = () => {
        size[0] = layer.clientWidth || 0;
        size[1] = layer.clientHeight || 0;
    };

    if (!disposed) {
        // The layer holds tags only: a previous Game that never reached dispose() (a crash before the
        // rebuild) must not leave its spans behind. A previous Game disposed later finds its spans gone.
        while (layer.firstChild) {
            layer.removeChild(layer.firstChild);
        }
        readLayerSize();
        const Observer = globalThis.ResizeObserver;
        if (typeof Observer === 'function') {
            // The layer's size without a layout read per frame (a read after the
            // last frame's text writes would force a synchronous layout).
            observer = new Observer((records) => {
                const rect = records[records.length - 1]?.contentRect;
                if (rect) {
                    size[0] = rect.width;
                    size[1] = rect.height;
                    observed[0] = 1;
                }
            });
            observer.observe(layer);
        }
    }

    /** Grows a pixel-string cache to cover `length` pixels (on a larger layer only). */
    const growCache = (cache, length) => {
        while (cache.length < length) {
            cache.push(null);
        }
    };

    const xString = (x) => {
        let text = xStrings[x];
        if (text == null) {
            text = `${x}px`;
            xStrings[x] = text;
        }
        return text;
    };

    const yString = (y) => {
        let text = yStrings[y];
        if (text == null) {
            text = `translate(-50%, -100%) translateY(${y}px)`;
            yStrings[y] = text;
        }
        return text;
    };

    const removeSpans = () => {
        for (const entry of entries) {
            entry.span.parentNode?.removeChild(entry.span);
        }
        entries = [];
    };

    /**
     * The tag's labels: [0] the code alone (no place yet), [p] „p CODE" for
     * every place a race can give (the rivals and the player).
     */
    const labelsFor = (code, count) => {
        const labels = [code];
        for (let place = 1; place <= count + 1; place++) {
            labels.push(`${place} ${code}`);
        }
        return labels;
    };

    const accentOf = (rig, index) => {
        const key = rig?.identity?.key ?? RIVAL_PALETTES[index % RIVAL_PALETTES.length];
        return PALETTES[key]?.crown ?? PALETTES[RIVAL_PALETTES[index % RIVAL_PALETTES.length]].crown;
    };

    const topOf = (rig) => {
        const max = rig?.descriptors?.bounds?.max;
        const top = max == null ? Number.NaN : (max[1] ?? max.y);
        return Number.isFinite(top) ? top : FALLBACK_TOP;
    };

    const makeSpan = (accent, label) => {
        const span = doc.createElement('span');
        span.className = 'rival-tag';
        const style = span.style;
        style.position = 'absolute';
        style.left = '0';
        style.top = '0';
        style.display = 'block';
        style.visibility = 'hidden';
        style.whiteSpace = 'nowrap';
        style.padding = '1px 6px 1px 5px';
        style.borderRadius = '4px';
        style.borderLeft = `${RIVAL_TAG_STYLE.accentPx}px solid ${accent}`;
        style.background = background;
        style.color = RIVAL_TAG_STYLE.text;
        style.fontFamily = RIVAL_TAG_STYLE.fontFamily;
        style.fontWeight = RIVAL_TAG_STYLE.fontWeight;
        style.fontSize = `${fontPx}px`;
        style.lineHeight = String(RIVAL_TAG_DECLUTTER.lineHeight);
        style.letterSpacing = '0.04em';
        style.fontVariantNumeric = 'tabular-nums';
        style.userSelect = 'none';
        style.transition = 'none';
        style.animation = 'none';
        style.willChange = individualTranslate ? 'transform, translate' : 'transform';
        span.textContent = label;
        return span;
    };

    /** Would `next`'s pill, its bottom at y, overlap a tag placed before it (by `margin` px more)? */
    const overlapsPlaced = (next, y, margin, count) => {
        for (let j = 0; j < count; j++) {
            if (j !== next && visited[j] === 1 && visibleNow[j] === 1
                // Both pills hang from their placed bottoms, centred in x, the same height.
                && Math.abs(pixelX[next] - pixelX[j]) < (widths[next] + widths[j]) / 2 + margin
                && Math.abs(y - placedY[j]) < pillHeight + margin) {
                return true;
            }
        }
        return false;
    };

    /**
     * Nearest first (a hidden tag ranks `sticky` farther), each tag takes the
     * lowest free place: its anchor, or, inside stackRange, up to stackLevels
     * steps above it (the pill's top on the layer). A step below last frame's
     * needs revealGapPx of clear space, and so does any place for a tag that
     * was hidden; no place hides it. Works on visibleNow in place.
     */
    const declutter = (count) => {
        visited.fill(0);
        for (let i = 0; i < count; i++) {
            if (visibleNow[i] === 0) {
                cluttered[i] = 0; // culled: no hysteresis to keep
                levels[i] = 0;
            }
        }
        for (let k = 0; k < count; k++) {
            let next = -1;
            let nextKey = Number.POSITIVE_INFINITY;
            for (let i = 0; i < count; i++) {
                if (visibleNow[i] === 1 && visited[i] === 0) {
                    const key = cluttered[i] === 1 ? distances[i] * RIVAL_TAG_DECLUTTER.sticky : distances[i];
                    if (key < nextKey) {
                        nextKey = key;
                        next = i;
                    }
                }
            }
            if (next < 0) {
                return;
            }
            visited[next] = 1;
            const reveal = cluttered[next] === 1;
            const reach = distances[next] <= RIVAL_TAG_DECLUTTER.stackRange ? RIVAL_TAG_DECLUTTER.stackLevels : 0;
            let level = -1;
            for (let step = 0; step <= reach; step++) {
                const y = pixelY[next] - step * stackStep;
                if (step > 0 && y - pillHeight < 0) {
                    break; // a step would push the pill off the layer's top
                }
                const margin = reveal || step < levels[next] ? RIVAL_TAG_DECLUTTER.revealGapPx : 0;
                if (!overlapsPlaced(next, y, margin, count)) {
                    level = step;
                    break;
                }
            }
            if (level < 0) {
                visibleNow[next] = 0;
                cluttered[next] = 1;
                levels[next] = 0;
            } else {
                cluttered[next] = 0;
                levels[next] = level;
                placedY[next] = pixelY[next] - level * stackStep;
            }
        }
    };

    return {
        setEntries(list) {
            if (disposed) {
                return;
            }
            removeSpans();
            const source = Array.isArray(list) ? list : [];
            const count = source.length;
            for (let i = 0; i < count; i++) {
                const { rig, code } = source[i];
                const labels = labelsFor(String(code ?? ''), count);
                const labelWidths = Float64Array.from(labels, (label) => estimateTagWidth(label, fontPx));
                const span = makeSpan(accentOf(rig, i), labels[0]);
                layer.appendChild(span);
                entries.push({ rig, code: String(code ?? ''), span, top: topOf(rig) + RIVAL_TAG_LIFT, labels, labelWidths });
            }
            lastX = new Int32Array(count).fill(UNSET);
            lastY = new Int32Array(count).fill(UNSET);
            pixelX = new Int32Array(count);
            pixelY = new Int32Array(count);
            lastZ = new Int16Array(count);
            places = new Int16Array(count);
            shown = new Uint8Array(count);
            visibleNow = new Uint8Array(count);
            distances = new Float64Array(count);
            widths = Float64Array.from(entries, (entry) => entry.labelWidths[0]);
            visited = new Uint8Array(count);
            cluttered = new Uint8Array(count);
            levels = new Uint8Array(count);
            placedY = new Int32Array(count);
        },

        setPosition(index, place) {
            if (disposed || !(index >= 0 && index < entries.length) || !Number.isInteger(place)) {
                return;
            }
            const value = place > 0 ? place : 0;
            if (places[index] === value) {
                return;
            }
            places[index] = value;
            const entry = entries[index];
            const label = entry.labels[value] ?? `${value} ${entry.code}`;
            entry.span.textContent = label;
            widths[index] = value < entry.labelWidths.length ? entry.labelWidths[value] : estimateTagWidth(label, fontPx);
        },

        setReducedMotion(on) {
            reducedMotion = on === true;
            // A hook for the page's CSS (data-reduced-motion): the tags themselves carry no transition or
            // animation either way, so there is nothing of theirs to switch off.
            if (!disposed && layer.dataset) {
                layer.dataset.reducedMotion = reducedMotion ? 'true' : 'false';
            }
        },

        update(camera, visible, followed = null) {
            const count = entries.length;
            if (disposed || count === 0) {
                return;
            }
            if (observed[0] === 0) {
                readLayerSize();
            }
            const width = size[0];
            const height = size[1];
            const active = visible !== false && camera != null && width > 0 && height > 0;
            if (active) {
                camera.updateWorldMatrix(true, false);
                const xLength = Math.ceil(width) + 1;
                const yLength = Math.ceil(height) + 1;
                if (xStrings.length < xLength) {
                    growCache(xStrings, xLength);
                }
                if (yStrings.length < yLength) {
                    growCache(yStrings, yLength);
                }
                const v = camera.matrixWorldInverse.elements;
                const p = camera.projectionMatrix.elements;
                const c = camera.matrixWorld.elements;
                const perspective = camera.isPerspectiveCamera === true;
                const zoom = camera.zoom > 0 ? camera.zoom : 1;
                // The followed car's distance from the camera (chase): rivals nearer than it show no tag.
                near[0] = -1;
                const own = followed?.body ?? followed?.root ?? null;
                if (own != null) {
                    own.updateWorldMatrix(true, false);
                    const o = own.matrixWorld.elements;
                    const ox = o[12] - c[12];
                    const oy = o[13] - c[13];
                    const oz = o[14] - c[14];
                    near[0] = Math.sqrt(ox * ox + oy * oy + oz * oz) - RIVAL_TAG_NEAR_MARGIN;
                }
                for (let i = 0; i < count; i++) {
                    visibleNow[i] = 0;
                    const rig = entries[i].rig;
                    const frame = rig?.body ?? rig?.root;
                    if (frame == null || rig.root?.visible === false) {
                        continue;
                    }
                    frame.updateWorldMatrix(true, false);
                    const m = frame.matrixWorld.elements;
                    const h = entries[i].top;
                    // The anchor: the body frame's (0, top, 0) in the world.
                    const wx = m[4] * h + m[12];
                    const wy = m[5] * h + m[13];
                    const wz = m[6] * h + m[14];
                    const vx = v[0] * wx + v[4] * wy + v[8] * wz + v[12];
                    const vy = v[1] * wx + v[5] * wy + v[9] * wz + v[13];
                    const vz = v[2] * wx + v[6] * wy + v[10] * wz + v[14];
                    const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15];
                    if (!(cw > 1e-6)) {
                        continue; // behind the camera (or on its plane)
                    }
                    const nx = (p[0] * vx + p[4] * vy + p[8] * vz + p[12]) / cw;
                    const ny = (p[1] * vx + p[5] * vy + p[9] * vz + p[13]) / cw;
                    if (!(nx >= -1 && nx <= 1 && ny >= -1 && ny <= 1)) {
                        continue; // off-screen
                    }
                    // The LOD metric (carLod): from the camera to the sprung body, FOV-normalised.
                    const dx = m[12] - c[12];
                    const dy = m[13] - c[13];
                    const dz = m[14] - c[14];
                    const metres = Math.sqrt(dx * dx + dy * dy + dz * dz);
                    if (metres < near[0]) {
                        continue; // beside or behind the followed car (chase)
                    }
                    const distance = metres / zoom;
                    const reach = perspective ? effectiveDistance(distance, camera.fov) : distance;
                    if (!(reach <= range)) {
                        continue;
                    }
                    distances[i] = reach;
                    pixelX[i] = Math.round(((nx + 1) / 2) * width);
                    pixelY[i] = Math.round(((1 - ny) / 2) * height);
                    visibleNow[i] = 1;
                }
                declutter(count);
            } else {
                visibleNow.fill(0);
                cluttered.fill(0);
                levels.fill(0);
            }

            for (let i = 0; i < count; i++) {
                const style = entries[i].span.style;
                if (visibleNow[i] === 0) {
                    if (shown[i] === 1) {
                        style.visibility = 'hidden';
                        shown[i] = 0;
                    }
                    continue;
                }
                // Nearer on top: one above every shown tag farther away (ties by order). The declutter keeps
                // the shown pills apart by the estimate; this settles a real pill wider than its estimate.
                let z = 1;
                for (let j = 0; j < count; j++) {
                    if (j !== i && visibleNow[j] === 1 && (distances[j] > distances[i] || (distances[j] === distances[i] && j > i))) {
                        z++;
                    }
                }
                if (z >= Z_STRINGS.length) {
                    z = Z_STRINGS.length - 1;
                }
                if (lastZ[i] !== z) {
                    style.zIndex = Z_STRINGS[z];
                    lastZ[i] = z;
                }
                const x = pixelX[i];
                if (lastX[i] !== x) {
                    if (individualTranslate) {
                        style.translate = xString(x);
                    } else {
                        style.left = xString(x);
                    }
                    lastX[i] = x;
                }
                const y = placedY[i];
                if (lastY[i] !== y) {
                    style.transform = yString(y);
                    lastY[i] = y;
                }
                if (shown[i] === 0) {
                    style.visibility = 'visible';
                    shown[i] = 1;
                }
            }
        },

        dispose() {
            if (disposed) {
                return;
            }
            observer?.disconnect();
            observer = null;
            removeSpans();
            disposed = true;
        },
    };
}
