/**
 * Builds the game's link previews, the 1200×630 cards that /game links show
 * in Facebook, Messenger, Viber, Telegram and X:
 *
 *   node scripts/game/build-share-image.mjs [output.png]
 *       public/images/og-game.png, every track's outline: a /game link
 *       without a known track.
 *   node scripts/game/build-share-image.mjs --tracks[=<dir>]
 *       one card per catalogue track, <dir>/{slug}.png (default
 *       public/images/og-game/), for /game?track={slug} (ApplyRouteSeo,
 *       W4.12): the outline, the wordmark and the Bulgarian name from
 *       config/game-track-names-bg.php.
 *   node scripts/game/build-share-image.mjs --car=<render.png> [output.png]
 *       og-game.png around our own car (W4.12): <render.png> is the Ultra
 *       parc-fermé three-quarter render (the lab's monza-parc-og pose,
 *       1200×630; at least 600×315), own „Падок" car only, nothing with "F1"
 *       on it. It fills the card and the copy sits on a shade on the left.
 *       Check that the car covers at least 40 % of the frame before it ships.
 *
 * WHY generated graphics and not screenshots of the game: when the first
 * card was made, the only car in the game was a third-party model whose
 * source, licence and livery were undocumented (growth plan §8, G3; replaced
 * by our own „Падок P26" in car wave 4, 02.10.2026). A share card is the
 * first thing a stranger sees and the image an ad would reuse, so it carries
 * nothing we cannot vouch for: the „Падок" wordmark, our own copy, our own car
 * and the track outlines, which come from public/game-tracks/*.json
 * (OpenStreetMap, ODbL; see LICENSE.txt there) and are credited on the card
 * itself, as everywhere else the site draws them. No "F1", no series or team
 * marks, no sponsor brands: the main card names no circuit, and a track card
 * uses the place where the circuit's name is a brand („Шпилберг" for
 * „Ред Бул Ринг", IMAGE_NAMES, as the hoardings say it).
 *
 * Sizes: a track card stays within 200 KB and the car card within 300 KB
 * (WhatsApp is commonly reported to skip larger previews); past that the PNG
 * is quantised to a palette (256, then 128, then 64 colours) before the
 * script gives up.
 *
 * Fonts: the site's display face is Exo 2, which the site loads from a CDN,
 * so it is usually not installed locally. The stack falls back to Segoe UI
 * Black (every Windows machine) and then to Inter/DejaVu. Install Exo 2 (OFL)
 * before regenerating if the cards should match the site's headings exactly.
 *
 * The outputs are committed; this script only needs to run again when the
 * track list, the names or the copy change. The og:image URL carries a
 * content hash (ApplyRouteSeo), so a regenerated card is re-scraped
 * automatically.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WIDTH = 1200;
export const HEIGHT = 630;

/** ODbL §4.3: a public Produced Work names its source. */
export const ATTRIBUTION = 'Трасета © OpenStreetMap contributors';

/** The same credit for one track (shareCard.js STORY_ATTRIBUTION). */
export const TRACK_ATTRIBUTION = 'Трасе © OpenStreetMap contributors';

export const TRACKS_DIR = new URL('../../public/game-tracks/', import.meta.url);
export const TRACK_NAMES_FILE = new URL('../../config/game-track-names-bg.php', import.meta.url);
const DEFAULT_OUTPUT = fileURLToPath(new URL('../../public/images/og-game.png', import.meta.url));
const DEFAULT_TRACKS_OUTPUT = fileURLToPath(new URL('../../public/images/og-game/', import.meta.url));

/** The name a track card prints where the Bulgarian short name is a sponsor brand. */
export const IMAGE_NAMES = Object.freeze({ red_bull_ring: 'Шпилберг' });

export const TRACK_CARD_MAX_BYTES = 200 * 1024;
export const CAR_CARD_MAX_BYTES = 300 * 1024;

const BRAND_RED = '#e10600';
const GROUND = '#0a0a0b';
const DISPLAY = "'Exo 2', 'Segoe UI', Inter, 'DejaVu Sans', sans-serif";
const TEXT = "Inter, 'Segoe UI', 'DejaVu Sans', sans-serif";

/** The track grid on the right: 6 × 4 cells for the 24 circuits. */
const GRID = { x: 648, y: 80, width: 500, height: 470, columns: 6 };

/** A track card's outline: the grid's place, for one track. */
const TRACK_BOX = { x: 640, y: 70, width: 500, height: 470 };

/** The widest a track card's name may run, left of the outline. */
const NAME_MAX_WIDTH = 520;

/** Outline points kept per track; the source has one point every 4 m. */
const OUTLINE_SAMPLES = 160;

/**
 * Top-down outline of one track, north up, exactly like the in-game minimap,
 * so the shapes match what players see in the lobby. Point 0 is the
 * start/finish line.
 *
 * The data's z grows NORTH (game:generate-track-data projects latitude onto
 * +z), while SVG y grows DOWN. The game flips z once in prepareTrack()
 * (track.js) and the minimap (Game.js buildMinimap) draws that flipped z as
 * y; this does the same flip, or every circuit would come out mirrored.
 * The old two-component [x, z] format is tolerated like in prepareTrack().
 *
 * @param {Array<[number, number, number]|[number, number]>} points
 * @returns {Array<[number, number]>}
 */
export function topDownOutline(points) {
    const step = Math.max(1, Math.floor(points.length / OUTLINE_SAMPLES));
    const outline = [];

    for (let i = 0; i < points.length; i += step) {
        const point = points[i];
        const north = point.length > 2 ? point[2] : point[1];
        outline.push([point[0], -north]);
    }

    return outline;
}

/**
 * Fits an outline into a box with ONE scale on both axes: stretching a track
 * makes it unrecognisable.
 *
 * @param {Array<[number, number]>} outline
 * @param {{x: number, y: number, width: number, height: number}} box
 * @returns {Array<[number, number]>}
 */
export function fitOutline(outline, box) {
    const xs = outline.map((p) => p[0]);
    const ys = outline.map((p) => p[1]);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const spanX = Math.max(1e-6, Math.max(...xs) - minX);
    const spanY = Math.max(1e-6, Math.max(...ys) - minY);
    const scale = Math.min(box.width / spanX, box.height / spanY);
    const offsetX = box.x + (box.width - spanX * scale) / 2;
    const offsetY = box.y + (box.height - spanY * scale) / 2;

    return outline.map(([x, y]) => [offsetX + (x - minX) * scale, offsetY + (y - minY) * scale]);
}

function pathData(points) {
    return points
        .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
        .join(' ') + ' Z';
}

function escapeXml(text) {
    return String(text)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}

/** The background, the glow behind the drawing and the left rule every card shares. */
function backdrop(glow) {
    return `<defs>
        <radialGradient id="glow" cx="${glow.x + glow.width / 2}" cy="${glow.y + glow.height / 2}" r="430" gradientUnits="userSpaceOnUse">
            <stop offset="0" stop-color="${BRAND_RED}" stop-opacity="0.26"/>
            <stop offset="0.55" stop-color="${BRAND_RED}" stop-opacity="0.07"/>
            <stop offset="1" stop-color="${BRAND_RED}" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="shade" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#141417"/>
            <stop offset="1" stop-color="${GROUND}"/>
        </linearGradient>
    </defs>

    <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#shade)"/>
    <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#glow)"/>

    <!-- Left rule: survives X's 2:1 crop, like the per-race cards (CircuitOgImage). -->
    <rect x="0" y="0" width="12" height="${HEIGHT}" fill="${BRAND_RED}"/>`;
}

/** „Падок." and „ИГРА", top left on every card. */
function wordmark() {
    return `<text x="76" y="118" font-family="${DISPLAY}" font-weight="900" font-size="46" fill="#fafafa">Падок<tspan fill="${BRAND_RED}">.</tspan></text>
    <text x="78" y="168" font-family="${TEXT}" font-weight="700" font-size="20" letter-spacing="5" fill="#a1a1aa">ИГРА</text>`;
}

/**
 * The whole card as one SVG document. Pure: the caller supplies the outlines.
 *
 * @param {Array<Array<[number, number]>>} outlines Top-down outlines, catalogue order
 * @returns {string}
 */
export function shareImageSvg(outlines) {
    const rows = Math.ceil(outlines.length / GRID.columns);
    const cellWidth = GRID.width / GRID.columns;
    const cellHeight = GRID.height / Math.max(1, rows);
    const padding = 11;

    const tracks = outlines.map((outline, index) => {
        const column = index % GRID.columns;
        const row = Math.floor(index / GRID.columns);
        const shape = fitOutline(outline, {
            x: GRID.x + column * cellWidth + padding,
            y: GRID.y + row * cellHeight + padding,
            width: cellWidth - padding * 2,
            height: cellHeight - padding * 2,
        });
        const [startX, startY] = shape[0];

        return `
        <path d="${pathData(shape)}" fill="none" stroke="#d4d4d8" stroke-opacity="0.78" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>
        <circle cx="${startX.toFixed(1)}" cy="${startY.toFixed(1)}" r="4.6" fill="${GROUND}"/>
        <circle cx="${startX.toFixed(1)}" cy="${startY.toFixed(1)}" r="3.2" fill="${BRAND_RED}"/>`;
    }).join('');

    const count = outlines.length;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
    ${backdrop(GRID)}

    ${wordmark()}

    <text font-family="${DISPLAY}" font-weight="900" font-size="66" fill="#fafafa">
        <tspan x="74" y="292">Карай</tspan>
        <tspan x="74" y="366">истинските</tspan>
        <tspan x="74" y="440">писти<tspan fill="${BRAND_RED}">.</tspan></tspan>
    </text>

    <text x="78" y="500" font-family="${TEXT}" font-weight="500" font-size="25" fill="#a1a1aa">${escapeXml(`${count} писти, построени по карта · в браузъра`)}</text>
    <text x="78" y="566" font-family="${TEXT}" font-weight="600" font-size="23" fill="#71717a">padok.bg/game</text>
    <text x="${GRID.x + GRID.width - padding}" y="566" text-anchor="end" font-family="${TEXT}" font-weight="500" font-size="14" fill="#52525b">${escapeXml(ATTRIBUTION)}</text>
${tracks}
</svg>`;
}

/**
 * One track's card (W4.12): its outline large on the right, its Bulgarian
 * name on the left, the wordmark and the OpenStreetMap credit. Nothing a
 * player typed: the card is the same for every link to the track.
 *
 * @param {string} name What the card prints (trackCardNames())
 * @param {Array<[number, number]>} outline Top-down outline (topDownOutline())
 * @returns {string}
 */
export function trackImageSvg(name, outline) {
    const shape = fitOutline(outline, TRACK_BOX);
    const [startX, startY] = shape[0];
    // Segoe UI Black, the usual fallback, averages about 0.64 em a letter
    // (the red period counted as one): „Силвърстоун" and „Хунгароринг"
    // shrink, „Баку" stops at 88 px.
    const nameSize = Math.min(88, Math.floor(NAME_MAX_WIDTH / ((Array.from(name).length + 1) * 0.64)));

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
    ${backdrop(TRACK_BOX)}

    ${wordmark()}

    <text x="74" y="330" font-family="${DISPLAY}" font-weight="900" font-size="${nameSize}" fill="#fafafa">${escapeXml(name)}<tspan fill="${BRAND_RED}">.</tspan></text>
    <text x="78" y="396" font-family="${TEXT}" font-weight="500" font-size="26" fill="#a1a1aa">С истинските завои · в браузъра</text>
    <text x="78" y="566" font-family="${TEXT}" font-weight="600" font-size="23" fill="#71717a">padok.bg/game</text>

    <path d="${pathData(shape)}" fill="none" stroke="#ffffff" stroke-opacity="0.07" stroke-width="22" stroke-linejoin="round" stroke-linecap="round"/>
    <path d="${pathData(shape)}" fill="none" stroke="#f4f4f5" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${startX.toFixed(1)}" cy="${startY.toFixed(1)}" r="12" fill="${GROUND}"/>
    <circle cx="${startX.toFixed(1)}" cy="${startY.toFixed(1)}" r="8" fill="${BRAND_RED}"/>
    <text x="${TRACK_BOX.x + TRACK_BOX.width}" y="590" text-anchor="end" font-family="${TEXT}" font-weight="500" font-size="15" fill="#71717a">${escapeXml(TRACK_ATTRIBUTION)}</text>
</svg>`;
}

/**
 * The copy over the car render (og-game.png, W4.12): a shade from the left
 * for the wordmark and the headline, a darker foot for padok.bg/game and the
 * credit. The render itself is the background (composeCarCard()).
 *
 * @param {number} count Tracks in the catalogue
 * @returns {string}
 */
export function carOverlaySvg(count) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
    <defs>
        <linearGradient id="left" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stop-color="${GROUND}" stop-opacity="0.92"/>
            <stop offset="0.33" stop-color="${GROUND}" stop-opacity="0.72"/>
            <stop offset="0.5" stop-color="${GROUND}" stop-opacity="0"/>
        </linearGradient>
        <linearGradient id="foot" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0.72" stop-color="${GROUND}" stop-opacity="0"/>
            <stop offset="1" stop-color="${GROUND}" stop-opacity="0.75"/>
        </linearGradient>
    </defs>

    <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#left)"/>
    <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#foot)"/>
    <rect x="0" y="0" width="12" height="${HEIGHT}" fill="${BRAND_RED}"/>

    ${wordmark()}

    <text font-family="${DISPLAY}" font-weight="900" font-size="58" fill="#fafafa">
        <tspan x="74" y="286">Карай</tspan>
        <tspan x="74" y="350">истинските</tspan>
        <tspan x="74" y="414">писти<tspan fill="${BRAND_RED}">.</tspan></tspan>
    </text>

    <text x="78" y="488" font-family="${TEXT}" font-weight="500" font-size="24" fill="#d4d4d8">${escapeXml(`${count} писти, построени по карта · в браузъра`)}</text>
    <text x="78" y="566" font-family="${TEXT}" font-weight="600" font-size="23" fill="#a1a1aa">padok.bg/game</text>
    <text x="${WIDTH - 24}" y="612" text-anchor="end" font-family="${TEXT}" font-weight="500" font-size="14" fill="#a1a1aa">${escapeXml(TRACK_ATTRIBUTION)}</text>
</svg>`;
}

/**
 * The Bulgarian short names, read from config/game-track-names-bg.php line
 * by line: inside `return [ … ];` every line must be `    'slug' => 'Име',`.
 * Anything else (a comment, a nested array, an escaped quote) fails, so a
 * format change in the PHP file can never feed a card half a name.
 *
 * @param {string} source The PHP file's contents
 * @returns {Record<string, string>}
 */
export function parseTrackNames(source) {
    const body = /\nreturn \[\n([\s\S]*?)\n\];\s*$/.exec(source.replaceAll('\r\n', '\n'))?.[1];
    if (body === undefined) {
        throw new Error('game-track-names-bg.php: no `return [ … ];` block at the end');
    }

    const names = new Map();
    for (const line of body.split('\n')) {
        const entry = /^ {4}'([a-z0-9_]+)' => '([^'\\]+)',$/.exec(line);
        if (entry === null) {
            throw new Error(`game-track-names-bg.php: not a 'slug' => 'Име' line: „${line}"`);
        }
        if (names.has(entry[1])) {
            throw new Error(`game-track-names-bg.php: ${entry[1]} twice`);
        }
        names.set(entry[1], entry[2]);
    }

    return Object.fromEntries(names);
}

/**
 * What each catalogue track's card prints: its Bulgarian name, or the place
 * (IMAGE_NAMES) where that name is a sponsor brand. Every track must have a
 * name; a missing one fails instead of printing the Latin catalogue name.
 *
 * @param {Array<{slug: string}>} catalogue public/game-tracks/index.json
 * @param {Record<string, string>} names parseTrackNames()
 * @returns {Array<{slug: string, name: string}>}
 */
export function trackCardNames(catalogue, names) {
    return catalogue.map(({ slug }) => {
        if (!Object.prototype.hasOwnProperty.call(names, slug)) {
            throw new Error(`config/game-track-names-bg.php has no name for „${slug}"`);
        }

        return { slug, name: IMAGE_NAMES[slug] ?? names[slug] };
    });
}

/** public/game-tracks/index.json: the catalogue, in its order. */
export function readCatalogue() {
    return JSON.parse(readFileSync(new URL('index.json', TRACKS_DIR), 'utf8'));
}

function trackPoints(slug) {
    return JSON.parse(readFileSync(new URL(`${slug}.json`, TRACKS_DIR), 'utf8')).points;
}

/**
 * Every catalogue track's outline, in public/game-tracks/index.json order.
 *
 * @returns {Array<Array<[number, number]>>}
 */
export function loadOutlines() {
    return readCatalogue().map(({ slug }) => topDownOutline(trackPoints(slug)));
}

/**
 * A card as a PNG within `maxBytes`: lossless when it fits, else quantised
 * to a palette of 256, 128, then 64 colours. Sharp is passed in, so the
 * selftest can run the module without it.
 *
 * @param {Function} sharp The sharp module's default export
 * @param {Buffer} input SVG or image bytes
 * @param {number} maxBytes
 * @returns {Promise<Buffer>}
 */
export async function encodePng(sharp, input, maxBytes) {
    const lossless = await sharp(input).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
    if (lossless.length <= maxBytes) {
        return lossless;
    }
    for (const colours of [256, 128, 64]) {
        const quantised = await sharp(input).png({ palette: true, colours, compressionLevel: 9, effort: 10 }).toBuffer();
        if (quantised.length <= maxBytes) {
            return quantised;
        }
    }

    throw new Error(`The card stays over ${maxBytes} B even with 64 colours`);
}

/**
 * og-game.png around the car render: the render fills the card (cropped
 * to 1200×630 around what draws the eye, the car) under carOverlaySvg().
 *
 * @param {Function} sharp The sharp module's default export
 * @param {Buffer} render The car render, PNG or JPEG
 * @param {number} count Tracks in the catalogue
 * @returns {Promise<Buffer>}
 */
export async function composeCarCard(sharp, render, count) {
    const { width = 0, height = 0 } = await sharp(render).metadata();
    if (width < WIDTH / 2 || height < HEIGHT / 2) {
        throw new Error(`The car render is ${width}×${height}; it needs at least ${WIDTH / 2}×${HEIGHT / 2}, or the card blurs`);
    }

    const card = await sharp(render)
        .resize(WIDTH, HEIGHT, { fit: 'cover', position: 'attention' })
        .flatten({ background: GROUND })
        .composite([{ input: Buffer.from(carOverlaySvg(count)) }])
        .png({ compressionLevel: 0 })
        .toBuffer();

    return encodePng(sharp, card, CAR_CARD_MAX_BYTES);
}

/**
 * The command line: `[output.png]`, `--tracks[=<dir>]` or
 * `--car=<render.png> [output.png]`. Paths resolve against the working
 * directory.
 *
 * @param {Array<string>} argv
 * @returns {{tracks: string|null, car: string|null, output: string|null}}
 */
export function parseArgs(argv) {
    const options = { tracks: null, car: null, output: null };
    for (const arg of argv) {
        if (arg === '--tracks') {
            options.tracks = DEFAULT_TRACKS_OUTPUT;
        } else if (arg.startsWith('--tracks=') && arg.length > '--tracks='.length) {
            options.tracks = resolve(arg.slice('--tracks='.length));
        } else if (arg.startsWith('--car=') && arg.length > '--car='.length) {
            options.car = resolve(arg.slice('--car='.length));
        } else if (arg.startsWith('-')) {
            throw new Error(`Unknown option „${arg}"`);
        } else if (options.output === null) {
            options.output = resolve(arg);
        } else {
            throw new Error(`One output path only, „${arg}" is a second one`);
        }
    }
    if (options.tracks !== null && (options.car !== null || options.output !== null)) {
        throw new Error('--tracks names its own files: no --car and no output path with it');
    }

    return options;
}

/** Checks the size, writes the file and says what it wrote. */
async function writeCard(sharp, png, output) {
    const { width, height } = await sharp(png).metadata();
    if (width !== WIDTH || height !== HEIGHT) {
        throw new Error(`Expected ${WIDTH}×${HEIGHT}, got ${width}×${height}`);
    }

    writeFileSync(output, png);
    console.log(`share image: ${output} (${width}×${height}, ${png.length} B)`);
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    // Loaded here, not at the top: the selftest imports the pure functions
    // above and must run where sharp's native binary is not installed.
    const { default: sharp } = await import('sharp');

    if (options.tracks !== null) {
        mkdirSync(options.tracks, { recursive: true });
        const names = parseTrackNames(readFileSync(TRACK_NAMES_FILE, 'utf8'));
        for (const { slug, name } of trackCardNames(readCatalogue(), names)) {
            const svg = trackImageSvg(name, topDownOutline(trackPoints(slug)));
            await writeCard(sharp, await encodePng(sharp, Buffer.from(svg), TRACK_CARD_MAX_BYTES), join(options.tracks, `${slug}.png`));
        }
        return;
    }

    const output = options.output ?? DEFAULT_OUTPUT;
    if (options.car !== null) {
        await writeCard(sharp, await composeCarCard(sharp, readFileSync(options.car), readCatalogue().length), output);
        return;
    }

    const png = await sharp(Buffer.from(shareImageSvg(loadOutlines())))
        .png({ compressionLevel: 9, adaptiveFiltering: true })
        .toBuffer();
    await writeCard(sharp, png, output);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    await main();
}
