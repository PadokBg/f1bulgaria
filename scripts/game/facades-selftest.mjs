/**
 * facades.js (step 7 W4, the facades FIX: Monaco first, the crowd texture), checked on the CPU:
 *
 *   - per class (the five streetWalls circuits / the others, day / night, desktop / phone): buildingMaterial draws the
 *     ribbon tile exactly on the street circuits, and today's punched tile everywhere else (Baku had the punched one
 *     until step 7 W6: the ribbon flashed more behind the fence it had then); the key is streetWalls, not the look.
 *     The emissive map, the material's values and its program key are the same
 *     in every class (0 new programs). Nothing keys on the device or the render tier, so tier R and the phone draw
 *     what the desktop draws;
 *   - the tiles' numbers, rasterised here (source-over in sRGB with area coverage, as the 2D canvas composites):
 *     plaster and glass, glass / plaster in linear luminance, the largest luminance swing along a row, the largest
 *     step between neighbouring column means (a vertical window side swept past a pixel) and the tile's mean;
 *   - the crowd: the shirts' luminance spread, the step between neighbouring seats' shirts, and no colour of the
 *     atlas, the circuit accents included, a saturated red for the flash meter (linear R / (R + G + B) ≥ 0.8); its
 *     blocks of 8 seats (step 7 W6 C1), as bright and at least as even as the crowd W4 signed, over every window of
 *     1 to 5 seats and sideways, the way it streams past a camera;
 *   - the band of glass on request (`glass`: a long low block, W6 B2): the same tile, material and program key;
 *   - a canvas without roundRect (Safari 15, Chrome 98, Firefox 111): the same crowd, on square seats;
 *   - unchanged where no change was meant: the punched tile, the night window map, and the crowd's shapes, seats,
 *     skins and hair draw today's operations (digests pinned from the pre-W4 file).
 *
 * The GPU part (skipped with --no-gpu; it runs in INT's GPU suite) renders a street wall and a punched wall under
 * one sun: one shader program for both, and the street wall's swing along its glass band far below the punched one's.
 *
 *   node scripts/game/facades-selftest.mjs [--no-gpu|--gpu] [--print]
 *
 * --print writes the measured numbers as JSON and checks nothing (to re-derive the pins).
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { runGpuHarness } from './lib/gpu-harness.mjs';

const PRINT = process.argv.includes('--print');

// ── A recording 2D canvas (facades.js draws every texture through it) ────

/** False: a browser whose canvas has no roundRect. */
let roundRectKnown = true;

/**
 * @returns {{context: object, ops: object[]}}
 */
function makeContext() {
    const state = { fillStyle: '#000000', strokeStyle: '#000000', globalAlpha: 1, lineWidth: 1, lineCap: 'butt' };
    const ops = [];
    let path = [];
    const round = (n) => (typeof n === 'number' ? Math.round(n * 1e6) / 1e6 : n);
    const pathOp = (name) => (...args) => path.push([name, ...args.map(round)]);
    const handlers = {
        fillRect: (x, y, w, h) => ops.push({ op: 'rect', x, y, w, h, style: state.fillStyle, alpha: state.globalAlpha }),
        beginPath: () => {
            path = [];
        },
        moveTo: pathOp('moveTo'),
        lineTo: pathOp('lineTo'),
        quadraticCurveTo: pathOp('quad'),
        arc: pathOp('arc'),
        ellipse: pathOp('ellipse'),
        rect: pathOp('rect'),
        roundRect: pathOp('roundRect'),
        closePath: pathOp('close'),
        fill: () => ops.push({ op: 'fill', path: [...path], style: state.fillStyle, alpha: state.globalAlpha }),
        stroke: () =>
            ops.push({ op: 'stroke', path: [...path], style: state.strokeStyle, alpha: state.globalAlpha, width: state.lineWidth, cap: state.lineCap }),
    };
    const context = new Proxy(
        {},
        {
            get: (target, prop) => (prop === 'roundRect' && !roundRectKnown ? undefined : prop in handlers ? handlers[prop] : prop in state ? state[prop] : () => {}),
            set: (target, prop, value) => {
                state[prop] = value;
                return true;
            },
        }
    );
    return { context, ops };
}

globalThis.document = {
    createElement: () => {
        const { context, ops } = makeContext();
        return { width: 0, height: 0, style: {}, ops, getContext: () => context };
    },
};

const { CIRCUITS, circuitFor } = await import('../../resources/js/game/circuits.js');
const { buildingMaterial, makeCrowdTexture } = await import('../../resources/js/game/facades.js');

let checks = 0;

/**
 * @param {string} name
 * @param {() => void} fn
 */
function check(name, fn) {
    if (PRINT) {
        return;
    }
    fn();
    checks++;
    console.log(`OK ${name}`);
}

// ── Colour ───────────────────────────────────────────────────────────────

/** @param {number} byte sRGB 0..255 → linear 0..1 */
function linear(byte) {
    const c = byte / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * @param {string} css '#rrggbb', 'rgb(r,g,b)' or 'rgba(r,g,b,a)'
 * @returns {{rgb: number[], a: number}}
 */
function parseColour(css) {
    if (css.startsWith('#')) {
        return { rgb: [1, 3, 5].map((i) => parseInt(css.slice(i, i + 2), 16)), a: 1 };
    }
    const parts = /^rgba?\(([^)]*)\)$/.exec(css.replace(/\s+/g, ''))[1].split(',').map(Number);
    return { rgb: parts.slice(0, 3), a: parts[3] ?? 1 };
}

/** Relative luminance of an sRGB triple (0..255). */
function luminance([r, g, b]) {
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** The flash meter's red test: linear R / (R + G + B). */
function redShare([r, g, b]) {
    const sum = linear(r) + linear(g) + linear(b);
    return sum > 0 ? linear(r) / sum : 0;
}

const digest = (value) => createHash('sha1').update(JSON.stringify(value)).digest('hex');
const fixed = (n, d = 4) => Number(n.toFixed(d));

// ── The facade tile, rasterised ──────────────────────────────────────────

/**
 * Source-over in sRGB with each pixel's covered area, for a canvas drawn only with fillRect.
 *
 * @param {object[]} ops
 * @param {number} size
 * @returns {Float64Array} size² linear luminances
 */
function rasterise(ops, size) {
    const rgb = new Float64Array(size * size * 3);
    for (const op of ops) {
        assert.equal(op.op, 'rect', 'the facade tile draws rectangles only');
        const { rgb: colour, a } = parseColour(op.style);
        const alpha = a * op.alpha;
        const x0 = Math.max(0, op.x);
        const y0 = Math.max(0, op.y);
        const x1 = Math.min(size, op.x + op.w);
        const y1 = Math.min(size, op.y + op.h);
        for (let py = Math.floor(y0); py < Math.ceil(y1); py++) {
            const cy = Math.min(py + 1, y1) - Math.max(py, y0);
            for (let px = Math.floor(x0); px < Math.ceil(x1); px++) {
                const k = alpha * cy * (Math.min(px + 1, x1) - Math.max(px, x0));
                const o = (py * size + px) * 3;
                for (let c = 0; c < 3; c++) {
                    rgb[o + c] = rgb[o + c] * (1 - k) + colour[c] * k;
                }
            }
        }
    }
    const lum = new Float64Array(size * size);
    for (let i = 0; i < size * size; i++) {
        lum[i] = luminance([Math.round(rgb[i * 3]), Math.round(rgb[i * 3 + 1]), Math.round(rgb[i * 3 + 2])]);
    }
    return lum;
}

/**
 * @param {object[]} ops the tile's recorded operations
 * @returns {object}
 */
function tileNumbers(ops) {
    const size = 128;
    const lum = rasterise(ops, size);
    const at = (x, y) => lum[Math.floor(y) * size + Math.floor(x)];
    // The window's glass: the widest rectangle in the glass colour slot (drawn right after the frame).
    const frame = ops.findIndex((op) => op.style === '#c8c4bb');
    const glass = ops[frame + 1];
    let rowSwing = 0;
    let glassRowSwing = 0;
    for (let y = 0; y < size; y++) {
        let lo = Infinity;
        let hi = -Infinity;
        for (let x = 0; x < size; x++) {
            lo = Math.min(lo, lum[y * size + x]);
            hi = Math.max(hi, lum[y * size + x]);
        }
        rowSwing = Math.max(rowSwing, hi - lo);
        // The rows wholly inside the window's glass (a whole-pixel margin off its fractional edges).
        if (y > glass.y + 1 && y + 1 < glass.y + glass.h - 1) {
            glassRowSwing = Math.max(glassRowSwing, hi - lo);
        }
    }
    const columns = Array.from({ length: size }, (_, x) => {
        let sum = 0;
        for (let y = 0; y < size; y++) {
            sum += lum[y * size + x];
        }
        return sum / size;
    });
    let columnStep = 0;
    for (let x = 0; x < size; x++) {
        columnStep = Math.max(columnStep, Math.abs(columns[(x + 1) % size] - columns[x]));
    }
    const plaster = luminance(parseColour(ops[0].style).rgb);
    const glassLum = at(glass.x + glass.w * 0.75, glass.y + glass.h * 0.75);
    return {
        ribbon: glass.w >= size,
        glassColour: glass.style,
        plaster: fixed(plaster),
        glass: fixed(glassLum),
        glassOverPlaster: fixed(glassLum / plaster, 3),
        rowSwing: fixed(rowSwing),
        glassRowSwing: fixed(glassRowSwing),
        columnStep: fixed(columnStep),
        mean: fixed(lum.reduce((s, v) => s + v, 0) / lum.length),
        digest: digest(ops),
    };
}

// ── The crowd atlas ──────────────────────────────────────────────────────

/**
 * @param {object[]} ops
 * @param {Set<string>} shirtStyles the shirt palette plus the accent
 * @returns {object}
 */
function crowdNumbers(ops, shirtStyles) {
    const cell = 512 / 20;
    const torsos = ops.filter((op) => op.op === 'fill' && op.path.some((p) => p[0] === 'quad'));
    const rows = new Map();
    for (const torso of torsos) {
        const [, x, y] = torso.path[0];
        const row = Math.floor((y - cell * 0.8) / cell + 1e-6);
        const seat = Math.floor(x / cell);
        if (!rows.has(row)) {
            rows.set(row, []);
        }
        rows.get(row).push({ seat, lum: luminance(parseColour(torso.style).rgb) });
    }
    const grid = Array.from({ length: 20 }, () => Array(20).fill(null));
    for (const [row, seats] of rows) {
        for (const { seat, lum } of seats) {
            grid[row][seat] = lum;
        }
    }
    let steps = 0;
    let stepSum = 0;
    let stepMax = 0;
    for (const seats of rows.values()) {
        seats.sort((a, b) => a.seat - b.seat);
        for (let i = 1; i < seats.length; i++) {
            if (seats[i].seat === seats[i - 1].seat + 1) {
                const step = Math.abs(seats[i].lum - seats[i - 1].lum);
                steps++;
                stepSum += step;
                stepMax = Math.max(stepMax, step);
            }
        }
    }
    const shirts = torsos.map((t) => luminance(parseColour(t.style).rgb));
    const styles = new Set(ops.map((op) => op.style));
    let reddest = { style: '', share: 0 };
    for (const style of styles) {
        const share = redShare(parseColour(style).rgb);
        if (share > reddest.share) {
            reddest = { style, share: fixed(share, 3) };
        }
    }
    // Everything but the shirt colours: shapes, seats, skins, hair, shadows, row edges.
    const shape = ops.map((op) => ({ ...op, style: shirtStyles.has(op.style) ? 'shirt' : op.style }));
    return {
        people: torsos.length,
        shirtMin: fixed(Math.min(...shirts)),
        shirtMax: fixed(Math.max(...shirts)),
        shirtRatio: fixed(Math.max(...shirts) / Math.min(...shirts), 2),
        seatStepMean: fixed(stepSum / steps),
        seatStepMax: fixed(stepMax),
        reddest,
        grid,
        shapeDigest: digest(shape),
        digest: digest(ops),
    };
}

const hashNoise = (n) => {
    const x = Math.sin(n * 12.9898) * 43758.5453;
    return x - Math.floor(x);
};

/** The crowd W4 signed (facades.js a3bb9705): each seat's shirt by its own hash, a third of them in the accent. */
const W4_SHIRTS = ['#ad5054', '#a6a39b', '#426d9c', '#a08535', '#43795b', '#7c588c', '#a2653b', '#aba9a2', '#4e545c', '#315a85', '#384049'];
const w4Grid = (accent) => {
    const accentLuminance = accent === null ? 0 : luminance([16, 8, 0].map((shift) => (((accent >> shift) & 255) * 0.55 + 70) | 0));
    return Array.from({ length: 20 }, (_, r) =>
        Array.from({ length: 20 }, (__, s) => {
            const seed = r * 131 + s * 17;
            if (hashNoise(seed * 1.31) > 0.84) {
                return null;
            }
            return accent !== null && hashNoise(seed * 5.13) < 0.32 ? accentLuminance : luminance(parseColour(W4_SHIRTS[Math.floor(hashNoise(seed * 1.37) * W4_SHIRTS.length)]).rgb);
        })
    );
};

/**
 * How even a crowd is, a free seat counted as its bench: the mean, the standard deviation over every window of k × k seats
 * (k = 1 … 5; the atlas repeats), and the range of a column k seats wide over all rows, which is what streams past sideways.
 *
 * @param {(number|null)[][]} grid [row][seat] linear luminance
 */
function evenness(grid) {
    const bench = luminance(parseColour('#505966').rgb);
    const at = (r, s) => grid[r % 20][s % 20] ?? bench;
    const all = Array.from({ length: 400 }, (_, n) => [Math.floor(n / 20), n % 20]);
    const mean = all.reduce((sum, [r, s]) => sum + at(r, s), 0) / 400;
    const deviation = [1, 2, 3, 4, 5].map((k) => {
        const windows = all.map(([r, s]) => {
            let sum = 0;
            for (let n = 0; n < k * k; n++) {
                sum += at(r + Math.floor(n / k), s + (n % k));
            }
            return sum / (k * k);
        });
        return Math.sqrt(windows.reduce((sum, w) => sum + (w - mean) ** 2, 0) / 400);
    });
    const columns = [1, 2, 3, 4, 5, 6, 8, 10].map((k) => {
        const strips = Array.from({ length: 20 }, (_, s) => {
            let sum = 0;
            for (let n = 0; n < 20 * k; n++) {
                sum += at(Math.floor(n / k), s + (n % k));
            }
            return sum / (20 * k);
        });
        return Math.max(...strips) - Math.min(...strips);
    });
    return { mean, deviation, columns };
}

/** The shirt palette as facades.js draws it: every torso's colour on the accent-free atlas. */
function shirtPalette(ops) {
    return new Set(ops.filter((op) => op.op === 'fill' && op.path.some((p) => p[0] === 'quad')).map((op) => op.style));
}

// ── Measure ──────────────────────────────────────────────────────────────

const STREET = Object.keys(CIRCUITS).filter((slug) => CIRCUITS[slug].streetWalls === true).sort();
const numbers = { street: STREET, classes: {}, tiles: {}, windowMap: null, crowd: {} };
const kindOf = ({ ribbon }, circuit) => (!ribbon ? 'punched' : circuit.look?.facade?.veil ? 'veiled' : 'ribbon');

for (const slug of Object.keys(CIRCUITS).sort()) {
    const circuit = circuitFor(slug);
    for (const night of [false, true]) {
        for (const lowPower of [false, true]) {
            const material = buildingMaterial(circuit, { night, look: circuit.look, lowPower });
            const tile = tileNumbers(material.map.image.ops);
            numbers.tiles[kindOf(tile, circuit)] ??= tile;
            numbers.classes[`${slug}|${night ? 'night' : 'day'}|${lowPower ? 'phone' : 'desktop'}`] = {
                ribbon: tile.ribbon,
                tile: tile.digest,
                emissiveMap: material.emissiveMap ? digest(material.emissiveMap.image.ops) : null,
                values: [material.color.getHex(), material.roughness, material.metalness, material.emissive.getHex(), material.emissiveIntensity],
                program: material.customProgramCacheKey(),
                repeat: [material.map.repeat.x, material.map.repeat.y],
            };
            if (material.emissiveMap && numbers.windowMap === null) {
                numbers.windowMap = digest(material.emissiveMap.image.ops);
            }
        }
    }
}

const plain = makeCrowdTexture(null);
const palette = shirtPalette(plain.image.ops);
numbers.crowd.none = crowdNumbers(plain.image.ops, palette);
numbers.crowd.name = plain.name;
const accents = [...new Set(Object.values(CIRCUITS).map((c) => c.crowdAccent ?? null).filter((a) => a !== null))].sort((a, b) => a - b);
for (const accent of accents) {
    const texture = makeCrowdTexture(accent);
    const accentStyles = [...shirtPalette(texture.image.ops)].filter((style) => !palette.has(style));
    const styles = new Set([...palette, ...accentStyles]);
    numbers.crowd[accent.toString(16).padStart(6, '0')] = {
        ...crowdNumbers(texture.image.ops, styles),
        accent: accentStyles,
        accentShare: fixed(Math.max(0, ...accentStyles.map((s) => redShare(parseColour(s).rgb))), 3),
    };
}

if (PRINT) {
    console.log(JSON.stringify(numbers, null, 2));
    process.exit(0);
}

// ── Pins ─────────────────────────────────────────────────────────────────

/** Pre-W4 facades.js (ee61c66d): the punched tile, the window map, the crowd's shapes and the program keys. */
const BASE = Object.freeze({
    punchedTile: '2ad03769d468aa1310711279772ef5b3767474c4',
    windowMap: '536b34239c0500c1c4fb0d9c0478a2f06574de9b',
    crowdShape: '63abe35d40230a8099c2a97ba1c9bd535ec08da5',
    people: 344,
    programDay: '||facadeRoof#629e432d',
    programNight: '||facadeRoof#629e432d',
    punched: { glassOverPlaster: 0.074, glassRowSwing: 0.8201, columnStep: 0.2145 },
});

/** The FIX's numbers (W4, 15.12.2026). */
const STREET_TILE = Object.freeze({ glassColour: '#9aa4ad', glassOverPlaster: 0.46, glassRowSwingMax: 0.001, rowSwingMax: 0.15, columnStepMax: 0.01 });

check('the street circuits are monaco, jeddah, baku, marina_bay and vegas', () => {
    assert.deepEqual(STREET, ['baku', 'jeddah', 'marina_bay', 'monaco', 'vegas']);
});

/** The street circuits that draw the ribbon: every streetWalls circuit. */
const RIBBON = STREET;

check('every class: the ribbon tile exactly on the street circuits, the same tile on phone and desktop, day and night', () => {
    for (const [key, entry] of Object.entries(numbers.classes)) {
        const slug = key.split('|')[0];
        assert.equal(entry.ribbon, RIBBON.includes(slug), key);
        assert.equal(entry.tile, numbers.tiles[kindOf(entry, circuitFor(slug))].digest, key);
        assert.deepEqual(entry.repeat, [0.25, 0.25], key);
    }
});

check('all five street circuits get the one ribbon tile, keyed on streetWalls; Monaco with a veil over it', () => {
    const tileOf = (circuit, options = {}) => tileNumbers(buildingMaterial(circuit, options).map.image.ops);
    for (const slug of RIBBON) {
        const tile = tileOf(circuitFor(slug));
        assert.equal(tile.ribbon, true, `${slug}: ribbon`);
        assert.equal(tile.digest, numbers.tiles[slug === 'monaco' ? 'veiled' : 'ribbon'].digest, `${slug}: the one ribbon tile`);
    }
    const { ribbon, veiled } = numbers.tiles;
    assert.ok(Math.abs(veiled.mean - ribbon.mean) < 0.02, `the veil keeps the wall's brightness: ${veiled.mean}, ${ribbon.mean}`);
    assert.ok(veiled.glassOverPlaster > ribbon.glassOverPlaster + 0.05 && veiled.glassOverPlaster < 0.7, `glass nearer to the plaster, still glass: ${veiled.glassOverPlaster}`);
    // The walls are the key, not the look: another circuit's look (its facade colour) moves nothing.
    assert.equal(tileOf(CIRCUITS.monza, { look: CIRCUITS.baku.look }).ribbon, false, "monza under baku's look");
    assert.equal(tileOf(CIRCUITS.baku, { look: CIRCUITS.monza.look }).ribbon, true, "baku under monza's look");
});

check("the punched tile is today's, operation for operation", () => {
    assert.equal(numbers.tiles.punched.digest, BASE.punchedTile);
});

check("the material's values, emissive map and program key do not depend on the street key or the device", () => {
    for (const [key, entry] of Object.entries(numbers.classes)) {
        const [slug, time] = key.split('|');
        const circuit = circuitFor(slug);
        const look = circuit.look ?? {};
        assert.equal(entry.values[0], look.facade?.colour ?? circuit.facadeColor ?? 0x8d8579, key);
        assert.deepEqual(entry.values.slice(1, 3), [0.8, 0], key);
        const lit = time === 'night' && look.facade?.windows !== false;
        assert.equal(entry.emissiveMap, lit ? BASE.windowMap : null, `${key}: the window map`);
        assert.deepEqual(entry.values.slice(3), lit ? [0xffffff, 0.9] : [0x000000, 1], key);
        assert.equal(entry.program, BASE.programDay, `${key}: the program key (the roof patch's text)`);
    }
    assert.equal(BASE.programDay, BASE.programNight, 'one roof patch key, day and night');
});

check('the punched tile keeps its numbers: dark glass in a vertical window side', () => {
    const tile = numbers.tiles.punched;
    assert.equal(tile.glassColour, '#3a4652');
    assert.equal(tile.glassOverPlaster, BASE.punched.glassOverPlaster);
    assert.equal(tile.glassRowSwing, BASE.punched.glassRowSwing);
    assert.equal(tile.columnStep, BASE.punched.columnStep);
});

check('the ribbon tile: lighter glass, flat rows through the glass, no vertical window side, only faint stains', () => {
    const tile = numbers.tiles.ribbon;
    const punched = numbers.tiles.punched;
    assert.equal(tile.glassColour, STREET_TILE.glassColour);
    assert.ok(Math.abs(tile.glassOverPlaster - STREET_TILE.glassOverPlaster) < 0.01, `glass/plaster ${tile.glassOverPlaster}`);
    assert.ok(tile.glassRowSwing <= STREET_TILE.glassRowSwingMax, `glass row swing ${tile.glassRowSwing} (punched ${punched.glassRowSwing})`);
    assert.ok(tile.rowSwing <= STREET_TILE.rowSwingMax, `row swing ${tile.rowSwing} (punched ${punched.rowSwing})`);
    assert.ok(tile.columnStep <= STREET_TILE.columnStepMax, `column step ${tile.columnStep} (punched ${punched.columnStep})`);
    console.log(
        `   ribbon: glass/plaster ${tile.glassOverPlaster} (punched ${punched.glassOverPlaster}), glass row swing ${tile.glassRowSwing} ` +
            `(${punched.glassRowSwing}), row swing ${tile.rowSwing} ` +
            `(${punched.rowSwing}), column step ${tile.columnStep} (${punched.columnStep}), mean ${tile.mean} (${punched.mean})`
    );
});

check("the crowd keeps today's people, seats, skins and hair, and its texture name", () => {
    assert.equal(numbers.crowd.name, 'crowd-atlas');
    assert.equal(numbers.crowd.none.people, BASE.people);
    assert.equal(numbers.crowd.none.shapeDigest, BASE.crowdShape);
});

check('a canvas without roundRect (Safari 15, Chrome 98, Firefox 111): the same crowd, on square seats', () => {
    roundRectKnown = false;
    const { ops } = makeCrowdTexture(null).image;
    roundRectKnown = true;
    const square = ([name, ...values]) => (name === 'roundRect' ? ['rect', ...values.slice(0, 4)] : [name, ...values]);
    assert.deepEqual(ops, plain.image.ops.map((op) => (op.path ? { ...op, path: op.path.map(square) } : op)));
    assert.equal(ops.filter(({ path }) => path?.[0]?.[0] === 'rect').length, 400, 'a seat for every place');
});

check('the crowd: the shirts within 8:1 in linear luminance, neighbouring seats closer', () => {
    const crowd = numbers.crowd.none;
    assert.ok(crowd.shirtRatio <= 8 && crowd.shirtMin >= 0.045 && crowd.shirtMax <= 0.4, JSON.stringify(crowd));
    assert.ok(crowd.seatStepMax <= 0.35, `largest seat step ${crowd.seatStepMax}`);
    console.log(`   shirts ${crowd.shirtMin}..${crowd.shirtMax} (${crowd.shirtRatio}:1), seat step mean ${crowd.seatStepMean}, max ${crowd.seatStepMax}`);
});

check('the veil over the crowd of one circuit: the same people, as bright, a quarter nearer to one another', () => {
    assert.deepEqual(Object.keys(CIRCUITS).filter((slug) => CIRCUITS[slug].crowdVeil), ['catalunya']);
    const { ops } = makeCrowdTexture(null, 0.25).image;
    assert.equal(digest(ops.slice(0, -1)), digest(plain.image.ops), 'one fill over the plain crowd');
    assert.deepEqual([ops.at(-1).style, ops.at(-1).w, ops.at(-1).h], ['rgba(93, 89, 93, 0.25)', 512, 512]);
});

check("no saturated red in any crowd atlas: shirts and every circuit's accent under 0.75 (the meter's line is 0.8)", () => {
    for (const [key, crowd] of Object.entries(numbers.crowd)) {
        if (key === 'name') {
            continue;
        }
        assert.ok(crowd.reddest.share < 0.75, `${key}: ${crowd.reddest.style} ${crowd.reddest.share}`);
        if (key !== 'none') {
            assert.equal(crowd.accent.length, 1, key);
            assert.ok(crowd.accentShare <= 0.7, `${key}: accent ${crowd.accent} ${crowd.accentShare}`);
            assert.equal(crowd.shapeDigest, BASE.crowdShape, `${key}: the same people`);
        }
    }
});

check('C1, the crowd in blocks: 8 neighbouring seats in one shirt; the national colour fills the first rows of a stand', () => {
    // The blocks as facades.js deals them: two rows deep, four seats wide, shifted from pair to pair.
    const blockOf = (r, s) => `${r >> 1}:${((s + (r >> 1) * 6) % 20) >> 2}`;
    const sizes = new Map();
    for (let n = 0; n < 400; n++) {
        const block = blockOf(Math.floor(n / 20), n % 20);
        sizes.set(block, (sizes.get(block) ?? 0) + 1);
    }
    assert.ok([...sizes.values()].every((seats) => seats >= 6 && seats <= 12), 'block sizes');
    for (const [key, crowd] of Object.entries(numbers.crowd)) {
        if (key === 'name') {
            continue;
        }
        const seen = new Map();
        crowd.grid.forEach((row, r) => row.forEach((lum, s) => {
            const block = blockOf(r, s);
            if (lum !== null) {
                assert.ok(!seen.has(block) || seen.get(block) === lum, `${key}: two shirts in block ${block}`);
                seen.set(block, lum);
            }
        }));
        if (key !== 'none') {
            const own = luminance(parseColour(crowd.accent[0]).rgb);
            const share = (rows) => {
                const people = rows.flat().filter((lum) => lum !== null);
                return people.filter((lum) => lum === own).length / people.length;
            };
            // The canvas' last rows are the stand's first (three flips the canvas).
            assert.ok(share(crowd.grid.slice(14)) > 0.6 && share(crowd.grid.slice(0, 14)) < 0.25, `${key}: ${share(crowd.grid.slice(14)).toFixed(2)} in front, ${share(crowd.grid.slice(0, 14)).toFixed(2)} behind`);
            assert.ok(Math.abs(share(crowd.grid) - 0.32) < 0.04, `${key}: ${share(crowd.grid).toFixed(3)} of the crowd in the national colour (W4: 0.32)`);
        }
    }
});

check('C1 keeps what W4 signed: as bright (at most 15 % darker, never brighter by 2 %), and no less even over any window of 1 to 5 seats or sideways', () => {
    const lines = [];
    for (const [key, crowd] of Object.entries(numbers.crowd)) {
        if (key === 'name') {
            continue;
        }
        const now = evenness(crowd.grid);
        const signed = evenness(w4Grid(key === 'none' ? null : parseInt(key, 16)));
        assert.ok(now.mean <= signed.mean * 1.02 && now.mean >= signed.mean * 0.84, `${key}: mean ${now.mean.toFixed(4)}, W4 ${signed.mean.toFixed(4)}`);
        const worst = (name) => Math.max(...now[name].map((value, k) => value / signed[name][k]));
        assert.ok(worst('deviation') <= 1 && worst('columns') <= 1, `${key}: ${worst('deviation').toFixed(2)} of W4's unevenness, sideways ${worst('columns').toFixed(2)}`);
        lines.push(`${key} mean ${(now.mean / signed.mean).toFixed(2)}, windows ${worst('deviation').toFixed(2)}, sideways ${worst('columns').toFixed(2)}`);
    }
    console.log(`   of W4's: ${lines.join('; ')}`);
});

check('glass: the ribbon tile on request, on circuits with punched windows, with the same material and program key', () => {
    for (const slug of ['monza', 'losail', 'spa']) {
        const circuit = circuitFor(slug);
        for (const night of [false, true]) {
            const [plainWall, glassWall] = [false, true].map((glass) => buildingMaterial(circuit, { night, look: circuit.look, glass }));
            assert.equal(tileNumbers(plainWall.map.image.ops).ribbon, false, slug);
            assert.equal(tileNumbers(glassWall.map.image.ops).digest, numbers.tiles.ribbon.digest, slug);
            assert.equal(glassWall.customProgramCacheKey(), plainWall.customProgramCacheKey(), slug);
            assert.equal(glassWall.color.getHex(), plainWall.color.getHex(), slug);
            assert.equal(glassWall.emissiveMap === null, plainWall.emissiveMap === null, slug);
        }
    }
});

// ── GPU: one program, and the swing the camera sees ──────────────────────

const GPU_MODULE = `
import * as THREE from 'three';
import { record, finish, fail } from '/padok-harness.js';
import { circuitFor } from '/game/circuits.js';
import { buildingMaterial } from '/game/facades.js';

try {
    const W = 128;
    const H = 64;
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    const camera = new THREE.OrthographicCamera(-4, 4, 2, -2, 0.1, 10);
    camera.position.set(0, 0, 5);
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(0.3, 0.5, 1);
    const luminance = (px, x, y) => {
        const o = (y * W + x) * 4;
        const lin = (c) => ((c / 255) <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
        return 0.2126 * lin(px[o]) + 0.7152 * lin(px[o + 1]) + 0.0722 * lin(px[o + 2]);
    };
    // One 8 x 4 m wall facing the camera, its uv in metres as ExtrudeGeometry gives them (u along, v up): 16 px a metre.
    const wall = (slug) => {
        const geometry = new THREE.PlaneGeometry(8, 4);
        const uv = geometry.attributes.uv;
        for (let i = 0; i < uv.count; i++) {
            uv.setXY(i, uv.getX(i) * 8, uv.getY(i) * 4);
        }
        const scene = new THREE.Scene();
        scene.add(sun, new THREE.AmbientLight(0xffffff, 0.3), new THREE.Mesh(geometry, buildingMaterial(circuitFor(slug), { night: false })));
        renderer.render(scene, camera);
        const px = new Uint8Array(W * H * 4);
        const gl = renderer.getContext();
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
        // Row 24 from the bottom is v = 1.5 m, the glass's lower half; row 8 is v = 0.5 m, plaster under the sill.
        let lo = Infinity;
        let hi = -Infinity;
        for (let x = 0; x < W; x++) {
            lo = Math.min(lo, luminance(px, x, 24));
            hi = Math.max(hi, luminance(px, x, 24));
        }
        let plaster = 0;
        for (let x = 0; x < W; x++) {
            plaster += luminance(px, x, 8) / W;
        }
        return { swing: hi - lo, glass: lo, plaster, programs: renderer.info.programs.length };
    };
    const punched = wall('monza');
    const street = wall('monaco');
    record('one shader program for the punched and the street facade', street.programs === punched.programs, street.programs + ' / ' + punched.programs);
    record('the street wall: its glass band nearly flat along the row', street.swing < 0.03, street.swing.toFixed(4));
    record('the punched wall: its windows swing the row', punched.swing > 0.15, punched.swing.toFixed(4));
    const ratio = street.glass / street.plaster;
    record('the street glass between 0.3 and 0.7 of its plaster, as drawn', ratio > 0.3 && ratio < 0.7, ratio.toFixed(3));
    finish();
} catch (error) {
    fail(error);
}
`;

const gpu = await runGpuHarness({ name: 'facades', module: GPU_MODULE, minChecks: 4 });

console.log(`facades-selftest: ${checks} Node checks passed${gpu.skipped ? '' : `, ${gpu.passed} GPU checks passed`}.`);
