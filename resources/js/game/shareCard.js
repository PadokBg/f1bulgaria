/**
 * Share images of a result, drawn on a 2D canvas:
 * - the 1200×630 card („Свали картинка“), buildShareCard();
 * - the 1080×1920 Stories card („Сподели в Story“), buildStoryCard(), for a
 *   lap or a race.
 *
 * The hero (W4.11), the player's car, is never read back from the visible
 * WebGL canvas: the renderer runs without preserveDrawingBuffer, so
 * toDataURL outside its frame returns black. The page renders the parc-fermé
 * pose on purpose (game.captureParcFerme behind shareContext.hero) and
 * heroPicture() asks for it from here, when an image is drawn: one
 * ImageBitmap per result for the Story's top 55 % and the card's right half.
 * Without one, or when the capture failed, the cards draw the track outline.
 *
 * Neither image carries a link: nobody can tap a URL painted into a PNG.
 * The link travels as text next to the image (shareLinks.js), and the image
 * only says where to go: „padok.bg/game“.
 *
 * Loaded lazily (dynamic import) by the share bar: it is needed only when a
 * player shares, and Game.js never imports it. Its one import is bgFormat.js,
 * a page-shared leaf (vite.config.js) that is on the page already.
 */

import { bgSeconds } from './bgFormat.js';

const WIDTH = 1200;
const HEIGHT = 630;

export const SHARE_CARD_WIDTH = WIDTH;
export const SHARE_CARD_HEIGHT = HEIGHT;

/**
 * The outline watermark: a square this big, this far from the right and
 * bottom edges (it ends at y 590, plus half its 14 px glow). The OpenStreetMap
 * credit sits under it.
 */
const CARD_OUTLINE = { size: 400, right: 60, bottom: 40 };
const CARD_CREDIT_Y = 600;

/** The hero on the 1200×630 card: its right half, cropped from the Story's picture. */
const CARD_HERO = { x: WIDTH / 2, y: 0, w: WIDTH / 2, h: HEIGHT };

const STATE_COLORS = {
    purple: '#e879f9',
    green: '#34d399',
    yellow: '#fbbf24',
    none: '#ffffff',
};

const BRAND_RED = '#e10600';
const GOLD = '#f5c14e';

/** The ribbon of the lobby's weekly track (GameLobbyHero „Пистата на седмицата"). */
const WEEK_RIBBON = 'ПИСТАТА НА СЕДМИЦАТА';

/**
 * „№3 от 14" only from five laps on the board up: „№2 от 3" reads as an
 * empty board, not a result. Below that, the plain „Позиция №3".
 */
const BOARD_MIN = 5;

/** A dark plate under text that sits on the hero. */
const PLATE = 'rgba(10,10,12,0.74)';

/*
 * Exo 2 is the site's display face (tailwind.config.js `font-display`, with
 * Inter as its fallback, the only other face the site loads). A canvas has no
 * CSS fallback: when the family is not loaded yet the browser draws with the
 * next one in the list, so the builders wait for it explicitly through the
 * Font Loading API. Without the API or the font (an old browser, a blocked
 * CDN) the card is still drawn, with the fallback.
 */
const DISPLAY_FAMILY = '"Exo 2", Inter, system-ui, -apple-system, sans-serif';

// Inter is the site's text face (tailwind.config.js `font-sans`) and, unlike
// Figtree, has Cyrillic.
const TEXT_FAMILY = 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif';
const FAMILIES = { display: DISPLAY_FAMILY, text: TEXT_FAMILY };

/**
 * The font CDN splits each face by unicode-range, and document.fonts.load()
 * without a sample text fetches only the Latin subset: the Cyrillic would
 * still fall back. Every glyph class the cards print is in here.
 */
const FONT_SAMPLE = 'Падок ИГРА Позиция П0123456789:.,№−±';

// ---------------------------------------------------------------------------
// The 1200×630 card
// ---------------------------------------------------------------------------

/**
 * A lap or a race as a 1200×630 PNG.
 *
 * @param {object} data
 * @param {'lap'|'race'} [data.kind] 'lap' by default. A race shows the
 *        finishing position, the total time, the format and the penalties,
 *        with the same fields as storyCardLayout()
 * @param {string} data.trackName Printed as given; see storyCardLayout() on
 *        choosing a Bulgarian name over the sponsor-branded index.json one
 * @param {number} [data.lapMs] Lap
 * @param {Array<number|null>} [data.sectorsMs] Lap
 * @param {number|null} [data.rank] Lap
 * @param {'purple'|'green'|'yellow'|'none'} [data.state] Lap
 * @param {number|null} [data.position] Race
 * @param {number|null} [data.totalMs] Race
 * @param {number|null} [data.penalties] Race, with penaltyMs, trackLimits, contactFaults
 * @param {number} [data.laps] Race, 3 by default
 * @param {number} [data.rivals] Race, 5 by default
 * @param {string|null} [data.level] Race: the level (raceLevels.js key), printed before the laps
 * @param {boolean} [data.unofficial] A guest or an invalid run: „(неофициално)", no rank
 * @param {string|null} [data.challengeUrl] Ignored since the card stopped
 *        painting links; accepted so older callers keep working
 * @param {Array<[number, number]>|null} [data.outline] The track outline
 *        (normalised 0..1 points from Game.minimap.path), a watermark
 *        credited to OpenStreetMap under it
 * @param {ImageBitmap|HTMLCanvasElement|null} [data.hero] The parc-fermé
 *        picture (W4.11): the right half, instead of the outline. Ignored
 *        when the share bar passes its slot (below)
 * @param {boolean} [data.week] The lap's track is the weekly one: a ribbon
 * @param {number|null} [data.boardSize] Lap: laps on the board, „№N от M" from BOARD_MIN up
 * @param {Array<'purple'|'green'|'yellow'|'none'>|null} [data.sectorStates] Lap: the chips' colours
 * @param {{text: string, ahead: boolean|null}|null} [data.gap] Lap: the gap to
 *        one of Чичо Падок's targets (shareLinks.js targetGapPhrase)
 * @param {Parameters<typeof heroPicture>[0]|null} [heroSlot] The share bar's
 *        slot: the hero then comes from heroPicture(heroSlot, capture),
 *        fetched while the fonts load
 * @param {Parameters<typeof heroPicture>[1]} [capture] The page's capture (shareContext.hero)
 * @returns {Promise<Blob>}
 */
export async function buildShareCard(data, heroSlot = null, capture = null) {
    const [hero] = await Promise.all([
        heroSlot ? heroPicture(heroSlot, capture) : data.hero,
        loadCardFonts([
            `900 150px ${DISPLAY_FAMILY}`,
            `700 34px ${DISPLAY_FAMILY}`,
            `600 34px ${TEXT_FAMILY}`,
        ]),
    ]);

    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    paintShareCard(canvas.getContext('2d'), { ...data, hero });

    return canvasToPng(canvas);
}

/**
 * Paints the 1200×630 card on any CanvasRenderingContext2D the caller owns.
 * Fonts must be loaded already (buildShareCard waits for them).
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {Parameters<typeof buildShareCard>[0]} data
 */
export function paintShareCard(ctx, data) {
    const hero = heroImage(data.hero);
    // With the hero in the right half, every text keeps to the left half.
    const right = hero ? CARD_HERO.x - 24 : WIDTH - 70;

    // Background: a dark gradient and a chequered band across the top.
    const gradient = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
    gradient.addColorStop(0, '#101014');
    gradient.addColorStop(1, '#1b1b22');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    if (hero) {
        drawCover(ctx, hero, CARD_HERO);
        // The picture's left edge melts into the background, and its foot
        // darkens under the map credit.
        shade(ctx, [CARD_HERO.x, 0, CARD_HERO.x + 160, 0], [[0, '#16161c'], [1, 'rgba(22,22,28,0)']], [CARD_HERO.x, 0, 160, HEIGHT]);
        shade(ctx, [0, HEIGHT - 110, 0, HEIGHT], [[0, 'rgba(10,10,12,0)'], [1, 'rgba(10,10,12,0.78)']], [CARD_HERO.x, HEIGHT - 110, CARD_HERO.w, 110]);
    }

    const square = 20;
    for (let x = 0; x < WIDTH / square; x++) {
        for (let y = 0; y < 2; y++) {
            ctx.fillStyle = (x + y) % 2 === 0 ? '#fafafa' : '#0a0a0a';
            ctx.fillRect(x * square, y * square, square, square);
        }
    }

    // Watermark: the track outline on the right, under the text.
    const outline = hero ? null : cleanOutline(data.outline);
    if (outline) {
        drawOutline(ctx, outline);
    }
    if (outline || hero) {
        // The outline is OpenStreetMap data and a downloaded card is a public
        // Produced Work too (ODbL §4.3), so it carries the Story's credit:
        // right-aligned below the drawing and its glow, clear of the
        // „padok.bg/game" line on the left. The hero shows the same track,
        // built from the same data, so it keeps the credit.
        paintStoryText(ctx, {
            ...cardText(WIDTH - CARD_OUTLINE.right, CARD_CREDIT_Y, [[STORY_ATTRIBUTION, hero ? '#a1a1aa' : '#71717a']], 'text', 600, 18, {
                maxWidth: CARD_OUTLINE.size + 80,
                minSize: 14,
            }),
            align: 'right',
        });
    }

    // The brand: „Падок" and the red dot, never "F1" (trademark).
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.font = `900 64px ${DISPLAY_FAMILY}`;
    ctx.textBaseline = 'top';
    ctx.fillText('Падок', 70, 90);
    ctx.fillStyle = BRAND_RED;
    const brandWidth = ctx.measureText('Падок').width;
    ctx.beginPath();
    ctx.arc(70 + brandWidth + 18, 90 + 52, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    paintStoryText(ctx, cardText(70, 200, [[String(data.trackName ?? ''), '#a1a1aa']], 'text', 600, 34, {
        maxWidth: right - 70,
        minSize: 24,
    }));

    // The headline, big, with the brand rule on its left like the TV
    // graphics: the lap time in the colour of the achievement, or the
    // finishing position.
    const race = data.kind === 'race';
    ctx.fillStyle = BRAND_RED;
    ctx.fillRect(62, 262, 8, 130);
    if (race) {
        paintRaceResult(ctx, data, right);
    } else {
        paintLapResult(ctx, data, right, Boolean(hero));
    }

    // The status slot, top right: „(неофициално)" or the lap's leaderboard
    // position, on a plate where it sits over the hero.
    const rank = race ? null : rankLabel(data);
    if (data.unofficial) {
        paintStoryText(ctx, {
            ...cardText(WIDTH - 110, 110, [['(неофициално)', '#a1a1aa']], 'text', 600, 32),
            align: 'right',
            ...(hero ? { pill: { y: 96, h: 62, pad: 30, r: 16, color: PLATE } } : {}),
        });
    } else if (rank) {
        const plate = data.rank === 1 ? 'rgba(245,193,78,0.18)' : 'rgba(255,255,255,0.08)';
        paintStoryText(ctx, {
            ...cardText(WIDTH - 110, 108, [[rank, data.rank === 1 ? GOLD : '#e4e4e7']], 'display', 700, 34),
            align: 'right',
            pill: { y: 96, h: 62, pad: 30, r: 16, color: hero ? PLATE : plate },
        });
    }

    if (data.week === true) {
        paintStoryText(ctx, {
            ...cardText(WIDTH - 96, 62, [[WEEK_RIBBON, '#ffffff']], 'display', 700, 18, { maxWidth: 360, minSize: 14 }),
            align: 'right',
            pill: { y: 54, h: 34, pad: 16, r: 17, color: BRAND_RED },
        });
    }

    const challenge = race ? 'Ще ме биеш ли? ' : 'Можеш ли по-бързо? ';
    paintStoryText(ctx, cardText(70, 545, [[challenge, '#a1a1aa'], ['padok.bg/game', '#fafafa']], 'text', 600, 26, {
        maxWidth: right - 70,
        minSize: 20,
    }));
}

/**
 * The 1200×630 lap: the time, up to three sector chips and the gap to one of
 * Чичо Падок's targets. Beside the hero the chips are narrower.
 */
function paintLapResult(ctx, data, right, narrow) {
    const lap = Number.isFinite(data.lapMs) ? formatLap(data.lapMs) : '—';
    paintStoryText(ctx, cardText(90, 250, [[lap, STATE_COLORS[data.state] ?? '#ffffff']], 'display', 900, 150, {
        maxWidth: right - 90,
        minSize: narrow ? 80 : 100,
    }));

    const chip = narrow ? { w: 150, step: 162, label: 12, value: 46, size: 24, y: 440 } : { w: 214, step: 230, label: 16, value: 62, size: 30, y: 437 };
    (Array.isArray(data.sectorsMs) ? data.sectorsMs : []).slice(0, 3).forEach((sector, i) => {
        const x = 90 + i * chip.step;
        const state = chipState(data.sectorStates?.[i]);
        ctx.fillStyle = chipFill(state);
        roundRect(ctx, x, 426, chip.w, 52, 14);
        ctx.fill();
        paintStoryText(ctx, cardText(x + chip.label, chip.y, [['S' + (i + 1), '#a1a1aa']], 'display', 700, chip.size));
        paintStoryText(ctx, cardText(x + chip.value, chip.y, [[formatSector(sector), sectorColor(state)]], 'display', 700, chip.size, {
            maxWidth: chip.w - chip.value - 10,
            minSize: narrow ? 16 : 22,
        }));
    });

    const gap = data.unofficial ? null : gapRun(data.gap);
    if (gap) {
        paintStoryText(ctx, cardText(90, 494, [gap], 'text', 600, 24, { maxWidth: right - 90, minSize: 18 }));
    }
}

/** The 1200×630 race: „П3" (gold for a win), the total time, the format and the penalties. */
function paintRaceResult(ctx, data, right) {
    const position = Number.isInteger(data.position) && data.position > 0 ? data.position : null;
    paintStoryText(ctx, cardText(90, 250, [[position === null ? '—' : `П${position}`, position === 1 ? GOLD : '#ffffff']], 'display', 900, 150, {
        maxWidth: right - 90,
        minSize: 100,
    }));

    const total = Number.isFinite(data.totalMs) ? formatLap(data.totalMs) : '—';
    paintStoryText(ctx, cardText(90, 440, [['Общо ', '#71717a'], [total, '#d4d4d8']], 'display', 700, 30, {
        maxWidth: right - 90,
        minSize: 22,
    }));

    const penalties = penaltyRuns(data);
    const details = [[raceFormatLine(data.laps, data.rivals, data.level), '#a1a1aa']];
    if (penalties) {
        details.push([' · ', '#52525b'], ...penalties);
    }
    paintStoryText(ctx, cardText(90, 486, details, 'text', 600, 24, {
        maxWidth: right - 90,
        minSize: 18,
    }));
}

/**
 * „№3 от 14" from BOARD_MIN laps on the board up, else „Позиция №3"; null
 * without a rank.
 */
function rankLabel(data) {
    if (!Number.isInteger(data.rank) || data.rank < 1) {
        return null;
    }
    const board = data.boardSize;

    return Number.isInteger(board) && board >= BOARD_MIN && data.rank <= board
        ? `№${data.rank} от ${board}`
        : `Позиция №${data.rank}`;
}

/** A state the chips know, else 'none'. */
function chipState(state) {
    return Object.keys(STATE_COLORS).includes(state) ? state : 'none';
}

/** A sector chip: its timing colour as a 16 % tint (#rrggbbaa), an uncoloured one a faint white. */
function chipFill(state) {
    return `${STATE_COLORS[state]}${state === 'none' ? '12' : '29'}`;
}

/** A sector time in its timing colour; an uncoloured one stays light grey. */
function sectorColor(state) {
    return state === 'none' ? '#e4e4e7' : STATE_COLORS[state];
}

/** „−0,4 с от Злато" as a run: green when the lap beat the target, amber when not. */
function gapRun(gap) {
    return typeof gap?.text === 'string' && gap.text !== '' ? [gap.text, gap.ahead === true ? STATE_COLORS.green : gap.ahead === false ? STATE_COLORS.yellow : '#e4e4e7'] : null;
}

/**
 * The hero only when it can be drawn: an ImageBitmap released by close()
 * reports 0 × 0, and anything else falls back to the outline.
 */
function heroImage(source) {
    return Number.isFinite(source?.width) && source.width > 0 && Number.isFinite(source.height) && source.height > 0 ? source : null;
}

/** Draws an image over a box like CSS `object-fit: cover`, centred. */
function drawCover(ctx, image, { x, y, w, h }) {
    const scale = Math.max(w / image.width, h / image.height);
    const sw = w / scale;
    const sh = h / scale;
    ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, x, y, w, h);
}

/** A linear gradient from [x0, y0, x1, y1] over the rectangle [x, y, w, h]. */
function shade(ctx, [x0, y0, x1, y1], stops, [x, y, w, h]) {
    const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
    stops.forEach(([at, color]) => gradient.addColorStop(at, color));
    ctx.fillStyle = gradient;
    ctx.fillRect(x, y, w, h);
}

/**
 * A top-anchored text box of the 1200×630 card: the same shape as the
 * Story's text ops, so both cards share one fitter (fitStoryText) and one
 * painter (paintStoryText).
 */
function cardText(x, y, runs, family, weight, size, fit = {}) {
    return { kind: 'text', x, y, runs, family, weight, size, baseline: 'top', ...fit };
}

/**
 * The outline as a faint watermark in the right half. The points are
 * normalised to a square (0..1), so they are only scaled.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<[number, number]>} outline
 */
function drawOutline(ctx, outline) {
    const { size } = CARD_OUTLINE;
    const left = WIDTH - size - CARD_OUTLINE.right;
    const top = HEIGHT - size - CARD_OUTLINE.bottom;

    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < outline.length; i++) {
        const [x, y] = outline[i];
        const px = left + x * size;
        const py = top + y * size;
        if (i === 0) {
            ctx.moveTo(px, py);
        } else {
            ctx.lineTo(px, py);
        }
    }
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 14;
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.stroke();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(225,6,0,0.35)';
    ctx.stroke();
    ctx.restore();
}

/**
 * m:ss.mmm from whole milliseconds. Integer maths, so 59 999.6 ms is
 * „1:00.000", never „0:60.000".
 */
function formatLap(ms) {
    const total = Math.max(0, Math.round(ms));
    const minutes = Math.floor(total / 60000);
    const seconds = Math.floor((total % 60000) / 1000);
    const millis = total % 1000;

    return `${minutes}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

// ---------------------------------------------------------------------------
// Stories card, 1080×1920 (9:16)
// ---------------------------------------------------------------------------
//
// The geometry lives in storyCardLayout(), a pure function of the result
// that scripts/game/share-card-selftest.mjs checks without a canvas;
// paintStoryCard() only replays that list of shapes on a 2D context.

export const STORY_WIDTH = 1080;
export const STORY_HEIGHT = 1920;

/**
 * Instagram and Facebook paint their own chrome over a Story: the progress
 * bar and avatar across the top ~250 px, the reply bar and link sticker
 * across the bottom ~300 px. Everything that has to be read sits between
 * these two lines; only background decoration runs under the chrome.
 * creativeCapture.js draws the same bands as capture guides.
 */
export const STORY_SAFE_TOP = 250;
export const STORY_SAFE_BOTTOM = STORY_HEIGHT - 300;

/**
 * The hero's band, the Story's top 55 % (1080×1056): the size heroPicture()
 * asks the page to render the parc-fermé picture at. The 1200×630 card crops
 * its right half (600×630, nearly the same shape) from it.
 */
export const STORY_HERO_HEIGHT = Math.round(STORY_HEIGHT * 0.55);

/** A capture that hangs must not hold the share: past this the cards go without the picture. */
const HERO_TIMEOUT_MS = 4000;

/**
 * The hero for one result (W4.11), asked of the page's capture
 * (shareContext.hero) once, at the Story band's size; both images use that
 * one picture. The builders call this when the share bar passes `slot`, an
 * object of its own that keeps the picture for the next image, so it runs
 * only while an image is drawn (the Story drawn ahead, or the first image
 * share) and never while driving. A throw, a rejection or no answer within
 * HERO_TIMEOUT_MS gives null: the cards draw the outline.
 *
 * `slot.free()` closes the picture (about 4.5 MB) at once rather than at the
 * next garbage collection, also one that arrives after the timeout, and
 * empties the slot, so the next call captures again: the bar calls it on a
 * new result and when its dialog closes. A card still being drawn from a
 * closed picture sees 0 × 0 and draws the outline (heroImage).
 *
 * @param {{picture?: Promise<ImageBitmap|null>|null, free?: (() => void)|null}} slot
 * @param {((size: {width: number, height: number}) => Promise<ImageBitmap|null>)|null} [capture]
 * @returns {Promise<ImageBitmap|null>|null} null, and nothing kept, without a capture
 */
export function heroPicture(slot, capture) {
    if (typeof capture !== 'function') {
        return null;
    }
    if (!slot.picture) {
        const captured = Promise.resolve().then(() => capture({ width: STORY_WIDTH, height: STORY_HERO_HEIGHT })).catch(() => null);
        const picture = Promise.race([captured, new Promise((resolve) => setTimeout(resolve, HERO_TIMEOUT_MS, null))]);
        slot.picture = picture;
        slot.free = () => {
            if (slot.picture === picture) {
                slot.picture = slot.free = null;
            }
            captured.then((bitmap) => bitmap?.close?.());
        };
    }

    return slot.picture;
}

const STORY_MARGIN = 90;
const STORY_CONTENT_WIDTH = STORY_WIDTH - STORY_MARGIN * 2;
const STORY_OUTLINE_BOX = { x: STORY_MARGIN, y: 450, width: STORY_CONTENT_WIDTH, height: 540 };

/**
 * race.js RACE_PENALTY_MS, RACE_TOTAL_LAPS and RACE_OPPONENTS, copied rather
 * than imported (race.js pulls in the simulation). The selftest pins them.
 */
const RACE_PENALTY_MS = 5000;
const RACE_LAPS = 3;
const RACE_RIVALS = 5;

/** raceLevels.js's level names (step 7 W3.4), copied for the same reason. */
const RACE_LEVEL_NAMES = Object.freeze({ novak: 'Новак', pilot: 'Пилот', champion: 'Шампион' });

/**
 * The outline is OpenStreetMap data (public/game-tracks/LICENSE.txt, ODbL), and
 * a shared card, the Story or the 1200×630 one, is a public Produced Work
 * (ODbL §4.3), so both credit it the same way the game's HUD does.
 */
export const STORY_ATTRIBUTION = 'Трасе © OpenStreetMap contributors';

/**
 * „Иван Петров" → „Иван П.": the JS twin of App\Support\PublicName::short().
 * A Story leaves the site, so the card never prints a full name even when a
 * caller hands it users.name. Idempotent, like the PHP version.
 *
 * @param {string|null|undefined} name
 * @returns {string}
 */
export function shortPublicName(name) {
    const tokens = String(name ?? '').trim().split(/\s+/u).filter(Boolean);

    if (tokens.length < 2) {
        return tokens[0] ?? '';
    }

    // The initial comes from the LAST token, so a middle name never leaks; a
    // last token without letters („Max 33") is dropped, not printed as „3.".
    const initial = tokens[tokens.length - 1].match(/\p{L}/u);

    return initial ? `${tokens[0]} ${initial[0].toUpperCase()}.` : tokens[0];
}

/**
 * Everything the Story shows, as absolute shapes on a 1080×1920 canvas.
 * Pure: no DOM, no canvas, no fonts. Text boxes carry a maxWidth and a
 * minSize; the painter shrinks, then truncates, whatever does not fit.
 *
 * @param {object} data
 * @param {'lap'|'race'} [data.kind] 'lap' by default
 * @param {string} data.trackName Printed as given. Choose the source on
 *        purpose: index.json `name` carries sponsor brands („Red Bull Ring",
 *        „Miami International Autodrome"). For a card that may run as a paid
 *        ad, pass the Bulgarian short name (the page's trackNames[slug]).
 * @param {number} [data.lapMs] Lap: the lap time
 * @param {Array<number|null>} [data.sectorsMs] Lap: up to three sectors
 * @param {'purple'|'green'|'yellow'|'none'} [data.state] Lap: the time's colour
 * @param {number|null} [data.rank] Lap: the leaderboard position
 * @param {number|null} [data.position] Race: the finishing position
 * @param {number|null} [data.totalMs] Race: time plus penalties
 * @param {number|null} [data.penalties] Race: the number of penalties
 * @param {number|null} [data.penaltyMs] Race: their total; penalties × 5 s by default
 * @param {number|null} [data.trackLimits] Race: cuts among the penalties
 * @param {number|null} [data.contactFaults] Race: contact penalties
 * @param {number} [data.laps] Race: 3 by default
 * @param {number} [data.rivals] Race: 5 by default
 * @param {string|null} [data.level] Race: the level (raceLevels.js key), printed before the laps
 * @param {string|null} [data.playerName] Full or short; always printed short
 * @param {boolean} [data.unofficial] A guest or an invalid run: „(неофициално)", no rank
 * @param {Array<[number, number]>|null} [data.outline] Game.minimap.path
 * @param {ImageBitmap|HTMLCanvasElement|null} [data.hero] The parc-fermé picture
 *        (W4.11): the top 55 % with a gradient, instead of the outline
 * @param {boolean} [data.week] The track is the weekly one: a ribbon
 * @param {number|null} [data.boardSize] Lap: laps on the board, „№N от M" from BOARD_MIN up
 * @param {Array<'purple'|'green'|'yellow'|'none'>|null} [data.sectorStates] Lap: the chips' colours
 * @param {{text: string, ahead: boolean|null}|null} [data.gap] Lap: the gap to a target
 * @returns {{width: number, height: number, ops: Array<object>}}
 */
export function storyCardLayout(data) {
    const ops = [];
    const box = STORY_OUTLINE_BOX;
    const race = data.kind === 'race';
    const hero = heroImage(data.hero);

    ops.push({ kind: 'linear', x0: 0, y0: 0, x1: 0, y1: STORY_HEIGHT, stops: [[0, '#16161b'], [1, '#0a0a0b']] });
    if (hero) {
        ops.push({ kind: 'image', image: hero, x: 0, y: 0, w: STORY_WIDTH, h: STORY_HERO_HEIGHT });
        // Dark under the platform's top chrome and the wordmark; then the
        // picture fades into the background (its colour at that height)
        // before the track name.
        ops.push({
            kind: 'linear',
            x0: 0,
            y0: 0,
            x1: 0,
            y1: STORY_HERO_HEIGHT,
            stops: [[0, 'rgba(10,10,11,0.85)'], [0.445, 'rgba(10,10,11,0)'], [0.663, 'rgba(15,15,18,0)'], [1, '#0f0f12']],
            box: [0, 0, STORY_WIDTH, STORY_HERO_HEIGHT],
        });
    } else {
        ops.push({
            kind: 'radial',
            cx: STORY_WIDTH / 2,
            cy: box.y + box.height / 2,
            r: 640,
            stops: [[0, 'rgba(225,6,0,0.30)'], [0.55, 'rgba(225,6,0,0.08)'], [1, 'rgba(225,6,0,0)']],
        });
    }
    ops.push({ kind: 'checker', x: 0, y: 0, width: STORY_WIDTH, rows: 2, size: 20 });
    ops.push({ kind: 'checker', x: 0, y: STORY_HEIGHT - 40, width: STORY_WIDTH, rows: 2, size: 20 });
    ops.push({ kind: 'rect', x: 0, y: 0, w: 12, h: STORY_HEIGHT, color: BRAND_RED });

    // The wordmark: „Падок" and the red period, never "F1" (trademark).
    ops.push(storyText(STORY_MARGIN, 330, [['Падок', '#fafafa'], ['.', BRAND_RED]], 'display', 900, 88));
    ops.push({ ...storyText(STORY_MARGIN + 4, 392, [['ИГРА', '#a1a1aa']], 'text', 600, 30), letterSpacing: 8 });

    if (data.week === true) {
        ops.push(storyText(STORY_WIDTH - STORY_MARGIN - 22, 318, [[WEEK_RIBBON, '#ffffff']], 'display', 700, 26, {
            align: 'right',
            maxWidth: 440,
            minSize: 20,
            pill: { y: 284, h: 46, pad: 22, r: 23, color: BRAND_RED },
        }));
    }

    const outline = hero ? null : cleanOutline(data.outline);
    if (outline) {
        const shape = fitPoints(outline, box);
        ops.push({
            kind: 'path',
            points: shape,
            strokes: [
                { width: 30, color: 'rgba(255,255,255,0.07)' },
                { width: 9, color: '#f4f4f5' },
            ],
        });
        ops.push({ kind: 'circle', cx: shape[0][0], cy: shape[0][1], r: 22, color: '#0f0f12' });
        ops.push({ kind: 'circle', cx: shape[0][0], cy: shape[0][1], r: 14, color: BRAND_RED });
    }
    if (outline || hero) {
        // A map credit under the drawing's right edge; only when there is a
        // drawing to credit. The hero shows the same track, built from the
        // same data.
        ops.push(storyText(STORY_WIDTH - STORY_MARGIN, 1030, [[STORY_ATTRIBUTION, hero ? '#a1a1aa' : '#71717a']], 'text', 600, 22, {
            align: 'right',
            maxWidth: STORY_CONTENT_WIDTH,
            minSize: 18,
        }));
    }

    ops.push(storyText(STORY_MARGIN, 1090, [[String(data.trackName ?? ''), '#d4d4d8']], 'text', 600, 46, {
        maxWidth: STORY_CONTENT_WIDTH,
        minSize: 30,
    }));

    // The headline, big, with the brand rule on its left like the TV
    // graphics (and the 1200×630 card). The rule is as tall as the headline,
    // and only the headline is indented next to it: every other line starts
    // at the margin, one left edge with the track name and the player.
    ops.push({ kind: 'rect', x: STORY_MARGIN, y: 1120, w: 10, h: 158, color: BRAND_RED });

    if (race) {
        pushRaceBlock(ops, data);
    } else {
        pushLapBlock(ops, data);
    }

    ops.push({ kind: 'rect', x: STORY_MARGIN, y: race ? 1470 : 1462, w: STORY_CONTENT_WIDTH, h: 2, color: 'rgba(255,255,255,0.10)' });

    const player = shortPublicName(data.playerName);
    if (player !== '') {
        ops.push(storyText(STORY_MARGIN, 1536, [[player, '#fafafa']], 'display', 800, 56, {
            maxWidth: STORY_CONTENT_WIDTH,
            minSize: 34,
        }));
    }

    const challenge = race ? 'Ще ме биеш ли? ' : 'Можеш ли по-бързо? ';
    ops.push(storyText(STORY_MARGIN, 1598, [[challenge, '#a1a1aa'], ['padok.bg/game', '#fafafa']], 'text', 600, 32, {
        maxWidth: STORY_CONTENT_WIDTH,
        minSize: 24,
    }));

    return { width: STORY_WIDTH, height: STORY_HEIGHT, ops };
}

/**
 * Lap: the time in the colour of the achievement; the position and the gap
 * to one of Чичо Падок's targets; the sectors as chips in their timing
 * colours.
 */
function pushLapBlock(ops, data) {
    const lap = Number.isFinite(data.lapMs) ? formatLap(data.lapMs) : '—';
    ops.push(storyText(STORY_MARGIN + 36, 1262, [[lap, STATE_COLORS[data.state] ?? '#ffffff']], 'display', 900, 176, {
        maxWidth: STORY_CONTENT_WIDTH - 36,
        minSize: 110,
    }));

    if (data.unofficial) {
        ops.push(storyText(STORY_MARGIN, 1340, [['(неофициално)', '#a1a1aa']], 'text', 600, 36));
    } else {
        const rank = rankLabel(data);
        const gap = gapRun(data.gap);
        const runs = [rank && [rank, data.rank === 1 ? GOLD : '#e4e4e7'], rank && gap && ['  ·  ', '#71717a'], gap].filter(Boolean);
        if (runs.length > 0) {
            ops.push(storyText(STORY_MARGIN, 1340, runs, 'display', 700, 38, { maxWidth: STORY_CONTENT_WIDTH, minSize: 26 }));
        }
    }

    // One 280 px chip per 300 px column, the time inset 20 px inside it.
    (Array.isArray(data.sectorsMs) ? data.sectorsMs : []).slice(0, 3).forEach((sector, i) => {
        const x = STORY_MARGIN + i * 300;
        const state = chipState(data.sectorStates?.[i]);
        ops.push({ kind: 'roundrect', x, y: 1376, w: 280, h: 62, r: 16, color: chipFill(state) });
        ops.push(storyText(x + 20, 1420, [[`S${i + 1} `, '#a1a1aa'], [formatSector(sector), sectorColor(state)]], 'display', 700, 40, {
            maxWidth: 240,
            minSize: 26,
        }));
    });
}

/**
 * Race: the finishing position as the headline („П3", gold for a win), then
 * the total time, the format and the penalties.
 */
function pushRaceBlock(ops, data) {
    const position = Number.isInteger(data.position) && data.position > 0 ? data.position : null;
    ops.push(storyText(STORY_MARGIN + 36, 1262, [[position === null ? '—' : `П${position}`, position === 1 ? GOLD : '#ffffff']], 'display', 900, 176, {
        maxWidth: STORY_CONTENT_WIDTH - 36,
        minSize: 110,
    }));

    const total = Number.isFinite(data.totalMs) ? formatLap(data.totalMs) : '—';
    const timeRuns = [['Общо ', '#71717a'], [total, '#e4e4e7']];
    if (data.unofficial) {
        timeRuns.push([' (неофициално)', '#a1a1aa']);
    }
    ops.push(storyText(STORY_MARGIN, 1350, timeRuns, 'display', 700, 40, {
        maxWidth: STORY_CONTENT_WIDTH,
        minSize: 28,
    }));

    ops.push(storyText(STORY_MARGIN, 1402, [[raceFormatLine(data.laps, data.rivals, data.level), '#d4d4d8']], 'text', 600, 32, {
        maxWidth: STORY_CONTENT_WIDTH,
        minSize: 24,
    }));

    const penalties = penaltyRuns(data);
    if (penalties) {
        ops.push(storyText(STORY_MARGIN, 1450, penalties, 'text', 600, 30, {
            maxWidth: STORY_CONTENT_WIDTH,
            minSize: 22,
        }));
    }
}

/**
 * „3 обиколки срещу 5 съперници", after the level when it is known
 * („Новак, 1 обиколка срещу 5 съперници"): the same phrase as shareLinks.js
 * raceFormatPhrase() (the selftest compares them).
 */
function raceFormatLine(laps, rivals, level = null) {
    const lapCount = Number.isInteger(laps) && laps > 0 ? laps : RACE_LAPS;
    const rivalCount = Number.isInteger(rivals) && rivals > 0 ? rivals : RACE_RIVALS;
    const levelPart = typeof level === 'string' && Object.keys(RACE_LEVEL_NAMES).includes(level) ? `${RACE_LEVEL_NAMES[level]}, ` : '';

    return `${levelPart}${lapCount} ${lapCount === 1 ? 'обиколка' : 'обиколки'} срещу ${rivalCount} ${rivalCount === 1 ? 'съперник' : 'съперници'}`;
}

/**
 * „Без наказания", or „Наказания: +10 с (срязвания: 1, удари: 1)" (the
 * podium's wording). Nothing when the count is unknown.
 *
 * @returns {Array<[string, string]>|null}
 */
function penaltyRuns(data) {
    const count = data.penalties;
    if (!Number.isInteger(count) || count < 0) {
        return null;
    }
    if (count === 0) {
        return [['Без наказания', '#34d399']];
    }

    const ms = Number.isFinite(data.penaltyMs) && data.penaltyMs >= 0 ? data.penaltyMs : count * RACE_PENALTY_MS;
    // Whole seconds read without a decimal: „+10 с“, but „+7,5 с“.
    const runs = [['Наказания: ', '#71717a'], [`+${bgSeconds(ms, 1).replace(',0', '')}`, '#fbbf24']];

    const cuts = data.trackLimits;
    const hits = data.contactFaults;
    if (Number.isInteger(cuts) && cuts >= 0 && Number.isInteger(hits) && hits >= 0) {
        runs.push([` (срязвания: ${cuts}, удари: ${hits})`, '#a1a1aa']);
    }

    return runs;
}

/**
 * Replays a storyCardLayout() on any CanvasRenderingContext2D. Fonts must be
 * loaded already (buildStoryCard waits for them); a missing font only means
 * the system fallback.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {{width: number, height: number, ops: Array<object>}} layout
 */
export function paintStoryCard(ctx, layout) {
    for (const op of layout.ops) {
        switch (op.kind) {
            case 'linear':
                shade(ctx, [op.x0, op.y0, op.x1, op.y1], op.stops, op.box ?? [0, 0, layout.width, layout.height]);
                break;
            case 'image':
                drawCover(ctx, op.image, op);
                break;
            case 'roundrect':
                ctx.fillStyle = op.color;
                roundRect(ctx, op.x, op.y, op.w, op.h, op.r);
                ctx.fill();
                break;
            case 'radial': {
                const gradient = ctx.createRadialGradient(op.cx, op.cy, 0, op.cx, op.cy, op.r);
                op.stops.forEach(([at, color]) => gradient.addColorStop(at, color));
                ctx.fillStyle = gradient;
                ctx.fillRect(0, 0, layout.width, layout.height);
                break;
            }
            case 'checker':
                for (let col = 0; col < op.width / op.size; col++) {
                    for (let row = 0; row < op.rows; row++) {
                        ctx.fillStyle = (col + row) % 2 === 0 ? '#fafafa' : '#0a0a0a';
                        ctx.fillRect(op.x + col * op.size, op.y + row * op.size, op.size, op.size);
                    }
                }
                break;
            case 'rect':
                ctx.fillStyle = op.color;
                ctx.fillRect(op.x, op.y, op.w, op.h);
                break;
            case 'circle':
                ctx.fillStyle = op.color;
                ctx.beginPath();
                ctx.arc(op.cx, op.cy, op.r, 0, Math.PI * 2);
                ctx.fill();
                break;
            case 'path':
                ctx.save();
                ctx.lineJoin = 'round';
                ctx.lineCap = 'round';
                for (const stroke of op.strokes) {
                    ctx.beginPath();
                    op.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
                    ctx.closePath();
                    ctx.lineWidth = stroke.width;
                    ctx.strokeStyle = stroke.color;
                    ctx.stroke();
                }
                ctx.restore();
                break;
            case 'text':
                paintStoryText(ctx, op);
                break;
            default:
                break;
        }
    }
}

/**
 * The size and runs a text box is drawn with: shrunk 2 px at a time down to
 * its minSize, then cut with „…" if it still overflows. A 40-character
 * circuit name or a long nickname must never run off the card.
 *
 * @param {{measureText: (text: string) => {width: number}, font: string}} ctx
 * @param {object} op A 'text' op from storyCardLayout()
 * @returns {{size: number, runs: Array<[string, string]>}}
 */
export function fitStoryText(ctx, op) {
    if (!op.maxWidth) {
        return { size: op.size, runs: op.runs };
    }

    const widthOf = (size, runs) => {
        ctx.font = storyFont(op, size);
        return runs.reduce((sum, [text]) => sum + ctx.measureText(text).width, 0);
    };
    const minSize = op.minSize ?? op.size;
    let size = op.size;

    while (size > minSize && widthOf(size, op.runs) > op.maxWidth) {
        size = Math.max(minSize, size - 2);
    }

    if (widthOf(size, op.runs) <= op.maxWidth) {
        return { size, runs: op.runs };
    }

    // Code points, not UTF-16 units: an emoji in a nickname is cut whole.
    const chars = op.runs.map(([text, color]) => [Array.from(text), color]);
    while (chars.length > 0) {
        const last = chars[chars.length - 1];
        if (last[0].length === 0) {
            chars.pop();
            continue;
        }
        last[0].pop();
        const candidate = chars.map(([text, color], i) => [
            i === chars.length - 1 ? `${text.join('').trimEnd()}…` : text.join(''),
            color,
        ]);
        if (widthOf(size, candidate) <= op.maxWidth) {
            return { size, runs: candidate };
        }
    }

    return { size, runs: [['…', op.runs[0]?.[1] ?? '#ffffff']] };
}

/**
 * Draws the Story on a canvas (or OffscreenCanvas) the caller owns and hands
 * it back, for callers that want a preview rather than a file.
 *
 * @param {HTMLCanvasElement|OffscreenCanvas} canvas
 * @param {Parameters<typeof storyCardLayout>[0]} data
 */
export function drawStoryCard(canvas, data) {
    canvas.width = STORY_WIDTH;
    canvas.height = STORY_HEIGHT;
    paintStoryCard(canvas.getContext('2d'), storyCardLayout(data));

    return canvas;
}

/**
 * The Story as a PNG, ready for navigator.share({files}) or a download.
 *
 * @param {Parameters<typeof storyCardLayout>[0]} data
 * @param {Parameters<typeof heroPicture>[0]|null} [heroSlot] As in buildShareCard
 * @param {Parameters<typeof heroPicture>[1]} [capture] As in buildShareCard
 * @returns {Promise<Blob>}
 */
export async function buildStoryCard(data, heroSlot = null, capture = null) {
    const [hero] = await Promise.all([
        heroSlot ? heroPicture(heroSlot, capture) : data.hero,
        loadCardFonts([
            `900 176px ${DISPLAY_FAMILY}`,
            `800 56px ${DISPLAY_FAMILY}`,
            `700 40px ${DISPLAY_FAMILY}`,
            `600 46px ${TEXT_FAMILY}`,
        ]),
    ]);

    return canvasToPng(drawStoryCard(document.createElement('canvas'), { ...data, hero }));
}

function storyText(x, y, runs, family, weight, size, fit = {}) {
    return { kind: 'text', x, y, runs, family, weight, size, ...fit };
}

function storyFont(op, size) {
    return `${op.weight} ${size}px ${FAMILIES[op.family] ?? TEXT_FAMILY}`;
}

/**
 * Paints a text op. With `pill` ({y, h, pad, r, color}) a rounded plate goes
 * under it first, as wide as the fitted text plus `pad` on each side: the
 * ribbon and the card's status slot, whose width depends on the font.
 */
function paintStoryText(ctx, op) {
    const { size, runs } = fitStoryText(ctx, op);

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = op.baseline ?? 'alphabetic';
    if ('letterSpacing' in ctx) {
        ctx.letterSpacing = `${op.letterSpacing ?? 0}px`;
    }
    ctx.font = storyFont(op, size);

    // Runs are painted left to right, so a right-aligned box starts one full
    // line width before its anchor.
    const width = runs.reduce((sum, [text]) => sum + ctx.measureText(text).width, 0);
    let x = op.align === 'right' ? op.x - width : op.x;
    if (op.pill) {
        ctx.fillStyle = op.pill.color;
        roundRect(ctx, x - op.pill.pad, op.pill.y, width + op.pill.pad * 2, op.pill.h, op.pill.r);
        ctx.fill();
    }
    for (const [text, color] of runs) {
        ctx.fillStyle = color;
        ctx.fillText(text, x, op.y);
        x += ctx.measureText(text).width;
    }
    ctx.restore();
}

/**
 * Only a real outline: at least 3 finite points. Anything else draws no
 * track rather than a stray line.
 *
 * @returns {Array<[number, number]>|null}
 */
function cleanOutline(outline) {
    if (!Array.isArray(outline)) {
        return null;
    }
    const points = outline.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));

    return points.length >= 3 ? points : null;
}

/**
 * Fits points into a box with one scale on both axes (a stretched track is
 * unrecognisable), centred.
 *
 * @param {Array<[number, number]>} points
 * @param {{x: number, y: number, width: number, height: number}} box
 * @returns {Array<[number, number]>}
 */
function fitPoints(points, box) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of points) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
    }
    const spanX = Math.max(1e-6, maxX - minX);
    const spanY = Math.max(1e-6, maxY - minY);
    const scale = Math.min(box.width / spanX, box.height / spanY);
    const left = box.x + (box.width - spanX * scale) / 2;
    const top = box.y + (box.height - spanY * scale) / 2;

    return points.map(([x, y]) => [left + (x - minX) * scale, top + (y - minY) * scale]);
}

function formatSector(ms) {
    if (!Number.isFinite(ms)) {
        return '—';
    }

    return ms >= 60000 ? formatLap(ms) : (ms / 1000).toFixed(3);
}

function canvasToPng(canvas) {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob) {
                resolve(blob);
            } else {
                reject(new Error('canvas.toBlob returned null'));
            }
        }, 'image/png');
    });
}

/**
 * Waits for the faces a card uses, with the Cyrillic sample (FONT_SAMPLE).
 * Never throws: a missing font is cosmetic, never a reason for a share to
 * fail.
 *
 * @param {Array<string>} fonts CSS font shorthands
 */
async function loadCardFonts(fonts) {
    if (typeof document === 'undefined' || !document.fonts?.load) {
        return;
    }
    try {
        await Promise.all(fonts.map((font) => document.fonts.load(font, FONT_SAMPLE)));
    } catch {
        // Blocked CDN or offline: the card is drawn with the system font.
    }
}
