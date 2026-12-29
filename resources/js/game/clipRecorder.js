/**
 * The replay / attract clip recorder (moved out of tvDirector.js in car wave
 * 5, W5-11): only the share flow needs it, so Game.js loads it on demand as a
 * chunk of its own instead of carrying it in the Game chunk. Presentation
 * only; it reads the canvas, never the simulation.
 *
 * Step 7 W4.8–W4.9: the clip carries the sound when Game passes a track, and
 * an optional burn-in (a strip: the short name, the running lap clock, the
 * sector chips, „Падок.“ and padok.bg/game), drawn by the same painter that
 * photos use (photoBlob).
 */

/**
 * The containers to try, best first. MP4/H.264 leads: it is what Instagram
 * Stories and WhatsApp take, and a WebM clip shared from an Android phone was
 * likely refused there (W1 lens). Chrome records MP4 since 126, Safari always
 * did; WebM stays for the rest (Firefox, older Chrome).
 *
 * The first type names its profile and level, High 4.0 with AAC (RM W4.8), so
 * the file says what it is instead of whatever the browser picks. Level 4.0
 * holds 8,192 macroblocks a frame and 245,760 a second: a capture-size clip
 * (1080×1920) fits at 30 fps and a player clip (720×1280) at 60, which is why
 * clipRate() records them at those rates (LD-A112). A larger frame, such as a
 * big clean canvas, outgrows the level and fails the encoder; the plain
 * `avc1` after it leaves the level to the browser, and that is why every type
 * still falls back to the next. A clip without an audio track skips the types
 * that name an audio codec.
 */
const CLIP_TYPES = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp9', 'video/webm'];

/** A player clip's burn-in frame at most: 720×1280 upright, 1280×720 lying. */
const PLAYER_LONG = 1280;
const PLAYER_SHORT = 720;

/**
 * How long the throwaway recording runs before the first clip of a page, ms.
 * A page's first recording opens the browser's video encoder, which took 0.47
 * to 0.54 s on the lab's PC: Chrome queues about ten frames for it and drops
 * the rest, so every first clip froze for 0.13 to 0.31 s in its first half
 * second and no second clip did (E-4, 22.12.2026). 600 left that fast PC
 * 27 ms to spare; 900 leaves a slower one a third of a second.
 */
const WARM_UP_MS = 900;

/** How often the throwaway looks whether the player has gone, ms. */
const WARM_UP_CHECK_MS = 50;

/** Whether a recording has run on this page, so its encoder is open. */
let warm = false;

const BRAND_RED = '#e10600';

/** The sector colours of the cards and the HUD (shareCard.js STATE_COLORS). */
const CHIP_COLORS = { purple: '#e879f9', green: '#34d399', yellow: '#fbbf24', none: '#ffffff' };

/** The site's display and text faces (tailwind.config.js), loaded by the page long before a replay. */
const DISPLAY_FONT = '"Exo 2", Inter, system-ui, sans-serif';
const TEXT_FONT = 'Inter, system-ui, sans-serif';

/**
 * @typedef {object} BurnIn The strip (W4.8). The page gives name, sectors and
 *          fullSize; Game.js adds clock and onFrame.
 * @property {string|null} name The short driver name; null prints none
 * @property {Array<{ms: number|null, state: 'purple'|'green'|'yellow'|'none'}>} sectors The lap's
 *           sectors: a chip takes its state's colour once the clock passes the sector's end
 * @property {() => ({lapMs: number|null, sector?: number, top?: boolean}|null)} clock The running lap
 *           clock, read on every painted frame; `sector` (the sectors already passed) lights their chips
 *           whatever the times say; `top` hangs the strip at the top of the frame (a capture's chase)
 * @property {(paint: (() => void)|null) => void} onFrame Game calls `paint` right after every render
 *           (main loop, attract loop, still frame) until it is handed null. It gets the same paint a
 *           second time where the clip begins after the throwaway recording: a new lap clock
 * @property {boolean} [fullSize] The admin capture: paint at the canvas' own size (the format's
 *           frame); otherwise a clip paints at most 720×1280 or 1280×720
 */

/**
 * Записва клип от canvas-а (реплеят/attract демото) — MediaRecorder върху
 * captureStream, в първия контейнер от CLIP_TYPES, който браузърът пише.
 * Encoder, който откаже още преди първото парче (H.264 хардуерът на някой
 * телефон спрямо размера на canvas-а), отстъпва на следващия контейнер с
 * оставащото време. null без поддръжка (скрит таб), никога reject.
 *
 * W4.8: `audioTrack` (sound.tapStream()) is recorded beside the video and
 * never stopped here; sound.releaseTap() ends it once this settles. With a
 * `burnIn`, the recorded canvas is the painter's: Game calls the function it
 * was handed through burnIn.onFrame after each render, and is handed null
 * when the recording ends or fails. Without onFrame there is nothing to paint
 * with, so the clip is the clean plate.
 *
 * Before the first clip of a page a throwaway of the same picture and sound
 * opens the encoder (WARM_UP_MS): nothing of it is kept, and its time is not
 * the clip's. When `gone` says meanwhile that the player has left, it stops,
 * no clip begins, and the answer is null.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {number} [seconds] 1..30
 * @param {MediaStreamTrack|null} [audioTrack]
 * @param {BurnIn|null} [burnIn] null: the clean plate
 * @param {() => boolean} [gone] Whether the player has left what the clip was to film
 * @returns {Promise<Blob|null>}
 */
export function recordClip(canvas, seconds = 12, audioTrack = null, burnIn = null, gone = () => false) {
    if (
        typeof MediaRecorder === 'undefined' ||
        !canvas ||
        typeof canvas.captureStream !== 'function'
    ) {
        return Promise.resolve(null);
    }
    const duration = clamp(Number.isFinite(seconds) ? seconds : 12, 1, 30) * 1000;
    let startedAt = performance.now();

    return new Promise((resolve) => {
        let paint = null;
        let settled = false;
        let types = [];
        let source = canvas;
        let fps = 60;
        let videoBitsPerSecond = 0;

        // Only a hook that took the paint is told again.
        const tell = (value) => {
            if (paint) {
                try {
                    burnIn.onFrame(value);
                } catch {
                    // Game's hook; the recording goes its way.
                }
            }
        };

        const finish = (blob) => {
            if (settled) {
                return;
            }
            settled = true;
            tell(null);
            resolve(blob);
        };

        // types[index], or the browser's own default once the list is spent.
        const attempt = (index) => {
            const mimeType = types[index];
            // On a cold page the throwaway goes first, in the same type: one
            // whose encoder refuses gives way to the next before the clip.
            const throwaway = !warm;
            const chunks = [];
            let stream = null;
            let recorder;
            let failed = false;
            // The canvas' own track only: the audio track belongs to the sound.
            const stopVideo = () => stream?.getVideoTracks().forEach((track) => track.stop());
            const next = () => {
                stopVideo();
                if (mimeType) {
                    attempt(index + 1);
                } else {
                    finish(null);
                }
            };
            try {
                stream = source.captureStream(fps);
                if (audioTrack) {
                    stream.addTrack(audioTrack);
                }
                recorder = new MediaRecorder(stream, {
                    ...(mimeType ? { mimeType } : {}),
                    videoBitsPerSecond,
                    ...(audioTrack ? { audioBitsPerSecond: 128000 } : {}),
                });
                recorder.ondataavailable = (event) => {
                    if (!throwaway && event.data && event.data.size > 0) {
                        chunks.push(event.data);
                    }
                };
                recorder.onerror = () => {
                    failed = true;
                    if (chunks.length === 0) {
                        next();
                    } else {
                        stopVideo();
                        finish(null);
                    }
                };
                recorder.onstop = () => {
                    if (failed) {
                        return;
                    }
                    stopVideo();
                    if (throwaway && !gone()) {
                        warm = true;
                        startedAt = performance.now();
                        tell(paint);
                        attempt(index);
                        return;
                    }
                    finish(chunks.length > 0 ? new Blob(chunks, { type: recorder.mimeType || mimeType || 'video/webm' }) : null);
                };
                // Throws (NotSupportedError) for a stream this type cannot record.
                recorder.start(1000);
            } catch {
                next();
                return;
            }
            const stop = () => {
                if (recorder.state !== 'inactive') {
                    recorder.stop();
                }
            };
            if (throwaway) {
                const until = performance.now() + WARM_UP_MS;
                const watch = setInterval(() => {
                    if (gone() || performance.now() >= until) {
                        clearInterval(watch);
                        stop();
                    }
                }, WARM_UP_CHECK_MS);
            } else {
                setTimeout(stop, Math.max(1000, duration - (performance.now() - startedAt)));
            }
        };

        try {
            if (typeof burnIn?.onFrame === 'function') {
                try {
                    const painter = createPainter(canvas, burnIn, burnIn.fullSize !== true);
                    if (painter) {
                        // At the recorded rate, not the screen's (120/144 Hz): frames
                        // 3/4 of a period apart, so a loop a hair early still paints.
                        const gap = 750 / clipRate(painter.canvas.width, painter.canvas.height)[0];
                        let paintedAt = -Infinity;
                        paint = () => {
                            const now = performance.now();
                            if (now - paintedAt >= gap) {
                                paintedAt = now;
                                try {
                                    painter.paint();
                                } catch {
                                    // A skipped frame, never an error in Game's loop.
                                }
                            }
                        };
                        burnIn.onFrame(paint);
                        source = painter.canvas;
                    }
                } catch {
                    // No 2D canvas or no hook: the clean plate is still a clip.
                    paint = null;
                }
            }
            [fps, videoBitsPerSecond] = clipRate(source.width, source.height);
            types = CLIP_TYPES.filter((type) => (audioTrack || !/mp4a|opus/.test(type)) && MediaRecorder.isTypeSupported?.(type));
            attempt(0);
        } catch {
            finish(null);
        }
    });
}

/**
 * The photo (W4.9) through the same painter as a clip frame. The painting and
 * the canvas copy happen synchronously, in the caller's task: Game renders
 * right before this call, and a WebGL canvas without preserveDrawingBuffer is
 * readable only in that task. The JPEG is encoded afterwards. burnIn null is
 * the plain canvas, as capturePhoto() always took it. null when no picture
 * comes out; never a reject.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {BurnIn|null} burnIn Its clock is read once; onFrame is not used
 * @param {string} [type]
 * @param {number} [quality]
 * @returns {Promise<Blob|null>}
 */
export function photoBlob(canvas, burnIn, type = 'image/jpeg', quality = 0.94) {
    return new Promise((resolve) => {
        try {
            const painter = burnIn ? createPainter(canvas, burnIn, false) : null;
            painter?.paint();
            (painter?.canvas ?? canvas).toBlob((blob) => resolve(blob ?? null), type, quality);
        } catch {
            resolve(null);
        }
    });
}

/**
 * Frame rate and video bitrate by the recorded frame (the fixed API has no
 * bitrate argument; LD-A112): a frame larger than a player clip's is a
 * capture-size clip (the admin capture's 1080-wide frames, or a clean canvas
 * bigger than a player's burn-in), 12 Mbps at 30 fps; otherwise 6 Mbps at 60.
 *
 * @param {number} width
 * @param {number} height
 * @returns {[number, number]} [fps, video bits per second]
 */
function clipRate(width, height) {
    return width * height > PLAYER_LONG * PLAYER_SHORT ? [30, 12000000] : [60, 6000000];
}

/**
 * The burn-in painter, one for clips and photos (W4.9): the source canvas
 * scaled into a 2D canvas, the strip on top. Its static parts (the
 * panel, the name, „Падок.“, padok.bg/game) are drawn once into a layer of
 * their own; a frame draws the source, that layer, the sector chips and the
 * clock, and never reads pixels back.
 *
 * @param {HTMLCanvasElement} source
 * @param {BurnIn} burnIn
 * @param {boolean} capped A player clip: at most PLAYER_SHORT × PLAYER_LONG,
 *        with even sides (H.264 halves the chroma)
 * @returns {{canvas: HTMLCanvasElement, paint: () => void}|null} null for a
 *          source without pixels
 */
function createPainter(source, burnIn, capped) {
    let width = source.width;
    let height = source.height;
    if (capped) {
        const scale = Math.min(1, PLAYER_LONG / Math.max(width, height), PLAYER_SHORT / Math.min(width, height));
        width = 2 * Math.round((width * scale) / 2);
        height = 2 * Math.round((height * scale) / 2);
    }
    if (!(width > 0 && height > 0)) {
        return null;
    }
    const unit = Math.min(width, height) / 100;
    const clock = typeof burnIn.clock === 'function' ? burnIn.clock : () => null;
    // A lap without a time (a race's first): the brand alone, no empty clock beside it.
    let timed = true;
    try {
        timed = clock() !== null;
    } catch {
        // It may work by the first frame; paint()'s caller catches it there.
    }
    const panelWidth = Math.min(width - 8 * unit, (timed || burnIn.name ? 92 : 34) * unit);
    const panelHeight = 14 * unit;
    const left = 4 * unit;
    // Upright frames keep the panel above a Story's reply bar (its lowest
    // 15.6 %, creativeCapture's STORIES_CHROME_BOTTOM); lying ones sit near
    // the bottom edge. In a capture's chase, 9:16 or 4:5, the car drives
    // through that place (E-4, LD-A131 §1 D), so there the panel hangs in the
    // sky, right under the Story's own top bar (13 %, STORIES_CHROME_TOP).
    const low = (height > width ? 0.84 * height : height - 6 * unit) - panelHeight;
    const high = 0.135 * height;
    const nameFont = `800 ${4 * unit}px ${DISPLAY_FONT}`;
    const brandFont = `900 ${5.6 * unit}px ${DISPLAY_FONT}`;
    const urlFont = `600 ${2.8 * unit}px ${TEXT_FONT}`;
    const clockFont = `800 ${5.2 * unit}px ${DISPLAY_FONT}`;

    const layer = canvasOf(Math.ceil(panelWidth), Math.ceil(panelHeight));
    const still = layer.getContext('2d');
    const drawStill = () => {
        still.clearRect(0, 0, layer.width, layer.height);
        still.textAlign = 'left';
        still.fillStyle = 'rgba(9,9,11,0.72)';
        still.fillRect(0, 0, panelWidth, panelHeight);
        still.fillStyle = BRAND_RED;
        still.fillRect(0, 0, unit, panelHeight);
        still.fillStyle = '#fff';
        if (burnIn.name) {
            still.font = nameFont;
            // Almost to „Падок.“: a full name with „(неофициално)“ behind it is about 70 units wide.
            still.fillText(String(burnIn.name), 3 * unit, 5 * unit, 60 * unit);
        }
        still.textAlign = 'right';
        still.font = brandFont;
        const dotWidth = still.measureText('.').width;
        still.fillText('Падок', panelWidth - 3 * unit - dotWidth, 6.6 * unit);
        still.fillStyle = BRAND_RED;
        still.fillText('.', panelWidth - 3 * unit, 6.6 * unit);
        still.fillStyle = 'rgba(255,255,255,0.8)';
        still.font = urlFont;
        still.fillText('padok.bg/game', panelWidth - 3 * unit, 11.2 * unit);
    };
    drawStill();
    // The game page may not have used these faces (or their Cyrillic part)
    // yet, and a canvas draws a face that is still loading with the fallback:
    // load them as shareCard.js does, then draw the layer again. The clock is
    // drawn every frame and takes its face from the frame it has landed.
    try {
        Promise.all([
            [nameFont, String(burnIn.name ?? '')],
            [brandFont, 'Падок.'],
            [urlFont, 'padok.bg/game'],
            [clockFont, '-:.0123456789'],
        ].map(([font, text]) => document.fonts.load(font, text))).then(drawStill, () => {});
    } catch {
        // No font loading API: the layer stays as drawn.
    }

    const canvas = canvasOf(width, height);
    const context = canvas.getContext('2d', { alpha: false });
    context.font = clockFont;
    const sectors = Array.isArray(burnIn.sectors) ? burnIn.sectors.slice(0, 3) : [];

    return {
        canvas,
        paint() {
            context.drawImage(source, 0, 0, width, height);
            const lap = clock();
            const top = lap?.top ? high : low;
            context.drawImage(layer, left, top);
            if (!timed) {
                return;
            }
            const lapMs = Number.isFinite(lap?.lapMs) ? lap.lapMs : null;
            const passed = Number.isInteger(lap?.sector) ? lap.sector : -1;
            // Without a clock nothing runs; otherwise the first chip not done does.
            let running = lapMs !== null || passed >= 0;
            // Where each sector ends on the lap clock; unknown after a missing time.
            let end = 0;
            for (let i = 0; i < sectors.length; i++) {
                const sector = sectors[i];
                end = end !== null && Number.isFinite(sector?.ms) ? end + sector.ms : null;
                if (i < passed || (end !== null && lapMs !== null && lapMs >= end)) {
                    context.fillStyle = CHIP_COLORS[sector?.state] ?? CHIP_COLORS.none;
                } else {
                    context.fillStyle = running ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.18)';
                    running = false;
                }
                context.fillRect(left + (30 + 10.2 * i) * unit, top + 7.6 * unit, 9 * unit, 2.4 * unit);
            }
            context.fillStyle = '#fff';
            context.fillText(lapText(lapMs), left + 3 * unit, top + 11.2 * unit);
        },
    };
}

/**
 * @param {number} width
 * @param {number} height
 * @returns {HTMLCanvasElement}
 */
function canvasOf(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
}

/**
 * The lap clock as the timing prints it: m:ss.mmm.
 *
 * @param {number|null} ms
 * @returns {string}
 */
function lapText(ms) {
    if (ms === null || ms < 0) {
        return '-:--.---';
    }
    const total = Math.floor(ms);
    const seconds = Math.floor(total / 1000) % 60;
    return `${Math.floor(total / 60000)}:${seconds < 10 ? '0' : ''}${seconds}.${String(total % 1000).padStart(3, '0')}`;
}

/**
 * @param {number} v
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
}
