/**
 * The real nature of one Game (Game.js `nature`, a desktop's High and Ultra):
 * reads the circuit's line out of nature/<pack>.js before the first phase of
 * the construction, because the look, the ground's colours and the rule beside
 * the road hang on it; fetches the pack meanwhile; builds it once the scenery
 * stands. The entry of the nature's lazy chunk: a phone, a lighter tier and a
 * circuit without the word `nature` fetch nothing of it.
 *
 * It never breaks a circuit. A line, a file or a name that is missing, a
 * picture that does not decode, an exception half way: one warning, and
 * today's drawn plants stand.
 */

import * as THREE from 'three';
import { realWorldFor } from './circuits.js';
import { GRASS_TEXTURE_MEAN } from './mesh.js';
import { NATURE_DEFAULTS } from './nature/defaults.js';
import { pavedTint } from './lightNature.js';
import { lightGroundUrl, packUrl } from './natureFiles.js';
import { vergeColours } from './natureGround.js';
import { showDrawnPlants } from './plantPlaces.js';
import { natureTasks } from './realNature.js';

/** One chunk a pack: a circuit's line comes with those of its kin. */
const LINES = {
    wood: () => import('./nature/wood.js'),
    broad: () => import('./nature/broad.js'),
    palm: () => import('./nature/palm.js'),
    dry: () => import('./nature/dry.js'),
    sand: () => import('./nature/sand.js'),
};

/** So long a start waits for the pack's files before it goes on with the drawn plants, milliseconds. */
const PATIENCE = 20000;

/** Today's painted bodies beside the road (nearGround.js `look.s`): what each of them is among the places. */
const BODIES = { h: 'hedge', s: 'shrub', b: 'bed', n: 'fern', r: 'reeds', m: 'marram' };

/** The light of the mountains behind a wood (backdrop.js MIST_LIGHT). */
const HILLS = [0.66, 0.71, 0.77];

const warn = (what, error) => console.warn(`The real nature ${what}; continuing with the drawn one.`, error);

/**
 * A line with everything it leaves out (nature/defaults.js).
 *
 * @param {object} own     nature/<pack>.js
 * @param {string} [tier]  A lighter tier (`phone`, `low`, `medium`): what the line says for it lies over the rest
 * @returns {object}
 */
export function natureLine(own, tier) {
    const line = { ...own, ...own.tier?.[tier] };
    const part = (name) => ({ ...NATURE_DEFAULTS[name], ...line[name] });

    return {
        ...NATURE_DEFAULTS,
        ...line,
        detail: part('detail'),
        beside: part('beside'),
        near: line.near === null ? null : part('near'),
        banks: line.banks === null ? null : part('banks'),
        ground: { cover: 'all', ...line.ground },
        look: { ...line.look, grade: { ...NATURE_DEFAULTS.grade, ...line.look?.grade } },
    };
}

/**
 * A line for the lighter desktop (circuits.js lessNatureFor): every branch only beside the road, the few-card shapes to
 * 110 m, half of the new trees, four in ten of the low plants, and those to 30 m; the photographed sky and the drawn people stay.
 *
 * @param {object} line  natureLine
 * @returns {object}
 */
export function lessOf(line) {
    const half = (n) => n / 2;

    return {
        ...line,
        less: true,
        detail: { near: Math.min(line.detail.near, 28), far: Math.min(line.detail.far, 110) },
        fill: line.fill.map(half),
        bands: line.bands.filter(({ to }) => to <= 30).map((band) => ({ ...band, plants: 0.4 * band.plants })),
        sky: null,
        people: null,
        // Without the real city that land is land.
        sea: null,
    };
}

/**
 * The rule beside the road for a line: the painted grass, scrub and thickets lie under the ground where real ones grow.
 * The line's `near: null` keeps the rule as it is, because its bodies are the places of the line's `rows`.
 *
 * @param {object|undefined} near  The track file's landmarks.near
 * @param {object} line            natureLine
 * @param {number} [grassTint]     The circuit's, for a line that names no verge
 * @returns {object|undefined}
 */
export function nearRule(near, line, grassTint = 0xffffff) {
    if (!near || line.near === null) {
        return near;
    }
    const { parcels, rows } = line;
    const { green, straw } = line.ground.palette;
    const land = green.map((c, k) => (c + straw[k]) / 2);
    const [fresh, dry] = vergeColours(line, new THREE.Color(GRASS_TEXTURE_MEAN).multiply(new THREE.Color(grassTint)));
    // The strip beside the road in its middle: straw's share over a whole lap is 0.43 (natureGround.js).
    const strip = fresh.map((c, k) => 0.57 * c + 0.43 * dry[k]);
    const thousandths = (colour, share) => colour.map((c) => Math.round(c * share * 1000));
    const { k: under, paint = [land, land.map((c) => c * 0.9)], ...rule } = line.near;
    const bodies = Object.entries(near.k ?? {}).map(([name, body]) => [name, BODIES[name] && !rows[BODIES[name]] ? [...under, body[3], ...paint] : body]);

    return {
        ...near,
        g: [0.92, 0.62].flatMap((share) => thousandths(strip, share)),
        // What the painted bodies near the road stand on (nearGround.js earth).
        v: thousandths(strip, 1),
        ...rule,
        // A field's tones stand in hundredths of the ground's: half the contrast is half the way back to 100.
        ...(parcels > 0 ? { p: near.p, t: near.t?.map((tone) => 100 + (tone - 100) * parcels) } : {}),
        ...(near.k ? { k: Object.fromEntries(bodies) } : {}),
    };
}

/**
 * The files of a line's pack: its shapes, its three pictures of plants, and the one or two surfaces the line names.
 *
 * @param {object} line  natureLine
 * @returns {Promise<{plants: object, data: ArrayBuffer, images: Record<string, ImageBitmap>}>} Rejects when one is missing
 */
export async function loadNature({ pack, ground, less = false }) {
    const read = async (file, address = packUrl(file)) => {
        const response = await fetch(address);
        if (!response.ok) {
            throw new Error(`realNature: ${file} answered ${response.status}`);
        }

        return response;
    };
    const bitmap = async (file, address) => createImageBitmap(await (await read(`${file}.webp`, address)).blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const index = read(`${pack}/plants.json`).then((response) => response.json());
    const pictures = index.then((plants) => {
        const names = [...new Set([ground.open, ground.wood, ground.verge].filter(Boolean))].map((name) => {
            if (!plants.ground[name]) {
                throw new Error(`realNature: the pack ${pack} has no ground ${name}`);
            }

            return [name, plants.ground[name].file];
        });

        if (less) {
            // The light nature's 512; one flat texel in the place of the relief.
            const flat = document.createElement('canvas');
            flat.width = flat.height = 1;
            const paint = flat.getContext('2d');
            paint.fillStyle = '#8080ff';
            paint.fillRect(0, 0, 1, 1);

            return Promise.all(names.flatMap(([name, file]) => [
                bitmap(file, lightGroundUrl(file)).then((image) => [name, image]),
                createImageBitmap(flat, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).then((image) => [`${name}-n`, image]),
            ]));
        }

        return Promise.all(names.flatMap(([name, file]) => [[name, file], [`${name}-n`, `${file}-n`]]).map(async ([name, file]) => [name, await bitmap(file)]));
    });
    const [plants, data, own, grounds] = await Promise.all([
        index,
        read(`${pack}/plants.bin`).then((response) => response.arrayBuffer()),
        Promise.all(['foliage', 'bark', 'far'].map(async (name) => [name, await bitmap(`${pack}/${name}${less && name !== 'far' ? '-m' : ''}`)])),
        pictures,
    ]);

    return { plants, data, images: Object.fromEntries([...own, ...grounds]) };
}

/** The pack's files, or null after a word in the console: when one is missing, or when they take too long. */
function patiently(line) {
    let late = false;
    const files = loadNature(line).then((loaded) => {
        if (late) {
            Object.values(loaded.images).forEach((image) => image.close());
        }

        return loaded;
    });

    return Promise.race([
        files,
        new Promise((resolve, reject) => {
            setTimeout(() => {
                late = true;
                reject(new Error(`realNature: no files after ${PATIENCE / 1000} s`));
            }, PATIENCE);
        }),
    ]).catch((error) => {
        warn('has no files', error);

        return null;
    });
}

/**
 * Reads the line and gives the Game its look. Before the Game's first phase.
 *
 * @param {import('./Game.js').Game} game  `circuit` and `landmarks` become the line's
 * @param {{slug: string}} trackData
 * @returns {Promise<{road: number[]|undefined, scenery: Promise<object>, build: (landing: () => Promise<void>) => Promise<void>}|null>}
 */
export async function startNature(game, { slug }) {
    const own = (await LINES[game.circuit.nature]()).default[slug];
    if (!own) {
        throw new Error(`realNature: the pack ${game.circuit.nature} has no line for ${slug}`);
    }
    const line = realWorldFor(game) ? natureLine(own) : lessOf(natureLine(own, 'medium'));
    const { circuit, landmarks } = game;
    // The real city paves the strip before the walls itself (realCity.js); a session without it has the paving in its tint.
    const strip = circuit.streetWalls === true && !game.realCity ? pavedTint(circuit) : circuit.grassTint;
    const { look, grassTint = strip, terrain, keyShift, sky, night } = line;
    line.hills ??= !night && (look.backdrop ?? circuit.look?.backdrop)?.type === 'mountains' ? HILLS : [1, 1, 1];
    const files = patiently(line);
    // The people come from their own pictures, and stay today's figures without them.
    const people = line.people
        ? import('./realPeople.js').then(({ loadPeople }) => loadPeople(line.people, game.maxAniso)).catch(() => null)
        : null;
    game.circuit = {
        ...circuit,
        grassTint,
        keyShift,
        look: { ...circuit.look, ...look, clouds: { ...circuit.look?.clouds, volume: (!night && sky) || null } },
        terrain: { ...circuit.terrain, ...terrain },
    };

    return {
        line,
        road: line.road,
        /** What trackside.js builds from: the rule beside the road, and which plants it leaves to the nature. */
        scenery: Promise.all([files, people]).then(([loaded, crowd]) => {
            const mine = landmarks && loaded ? { ...landmarks, near: nearRule(landmarks.near, line, grassTint) } : landmarks;

            return {
                landmarks: crowd?.landmarks(mine) ?? mine,
                // The beds keep their earth: plants stand in it.
                plants: loaded ? { mine: Object.keys(line.rows).filter((kind) => kind !== 'dune' && kind !== 'bed') } : null,
                attach: () => crowd?.attach(game.trackGroup, game.circuit),
            };
        }),
        /** Stands the plants into the finished track, a task at a time. Never rejects. */
        async build(landing) {
            const loaded = await files;
            if (!loaded || game.disposed) {
                Object.values(loaded?.images ?? {}).forEach((image) => image.close());

                return;
            }
            try {
                await landing();
                const work = game.constructed && !game.disposed && natureTasks({
                    trackGroup: game.trackGroup,
                    track: game.track,
                    circuit: game.circuit,
                    line,
                    files: loaded,
                    maxAniso: game.maxAniso,
                    ultra: game.quality.csmQuality === 'ultra',
                });
                while (work && !game.disposed && !work.next().done) {
                    await landing();
                }
            } catch (error) {
                warn('failed to build', error);
                showDrawnPlants(game.trackGroup.getObjectByName('scenery'), true);
            }
        },
    };
}
