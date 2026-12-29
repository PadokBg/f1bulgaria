/**
 * Self-test that pins the presentation contract of the prepared track (step 7 W3b, rule 5 / LB-2).
 *
 *   node scripts/game/track-contract-selftest.mjs            the gate (test:game, every wave)
 *   node scripts/game/track-contract-selftest.mjs --cells    print every (item, track) digest as JSON (to diff two trees)
 *   node scripts/game/track-contract-selftest.mjs --print    print the PINS block for the current tree (LANDMARKS: after every
 *                                                            game:build-landmarks; ITEM and TRACK: a lead decision)
 *
 * Why it exists: the scene is built from the prepared track. decor.js, trackside.js, vegetation.js, mesh.js,
 * surfaceShader.js and trackWear.js read sim.js curvatureRanges / runoffRanges; replayDriver.js, ghostSectors.js and
 * camera.js read track.js bankAt / heightAt / findKerbRanges / projectOnTrack and FRAME_EVERY; surfaceShader.js paints
 * the grid boxes from race.js gridSlot / RACE_OPPONENTS. W3a measured its fences, barriers, trees, kerbs, TV posts and
 * grid paint on those outputs. The sim & race wave (W3b) may change only the racing line of the prepared track
 * (raceOffset and raceCurv, which the rubber line, the TV posts and the chase feed-forward follow by design) and may
 * add new fields; everything else stays bit-identical to the W2 snapshot on every track.
 *
 * Checks, per track of public/game-tracks/index.json (prepareTrack(data, circuitFor(slug)), as createSimFromData):
 *   1. every prepared-track field except raceOffset and raceCurv, by value (typed arrays by their bytes);
 *   2. sim.js curvatureRanges at the thresholds the readers use, and runoffRanges;
 *   3. track.js curvatureRanges at the same thresholds, findKerbRanges, bankAt and heightAt at four points per segment,
 *      and projectOnTrack on a lattice around the road (with and without a hint);
 *   4. race.js gridSlot for every grid box, and the constants FRAME_EVERY and RACE_OPPONENTS.
 * A new prepared-track field is allowed and reported. The pins are per item (over all tracks) and per track (over all
 * items), so a change names both. Pinned once in W3b B0 on the W2 snapshot; never re-pinned in W3 (plan §6.2). A
 * change after W3 needs a lead decision, because the W3a scene measurements rest on these values.
 *
 * The landmarks (OSM outlines, trees, scenery rows, water) are roadside data that the simulation never reads. Since W6
 * (W6-D2) they are in none of the pins above and in no part of `combined`. They have checks of their own:
 *   5. the landmarks object of each file, raw: prepareTrack drops the keys it does not know, so the prepared field
 *      alone would not see the scenery rows and the water;
 *   6. the prepared track carries the stands, houses and trees of that object with z mirrored, nothing else changed;
 *   7. each file with its landmarks object taken out is byte for byte the file the anti-cheat replays against;
 *   8. the object holds no key that nobody reads, and `storeys`, `fill` and `planted`, which prepareTrack drops, have the
 *      form their readers count on: one character a house, two lists of forest seeds, and runs of places in the list of
 *      trees; where circuits.js counts the planted ones from an index on, the last run is that one.
 *
 * Exits 1 when a check fails.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { circuitFor } from '../../resources/js/game/circuits.js';
import { RACE_OPPONENTS, gridSlot } from '../../resources/js/game/race.js';
import { FRAME_EVERY, curvatureRanges as simCurvatureRanges, runoffRanges } from '../../resources/js/game/sim.js';
import {
    bankAt,
    curvatureRanges as trackCurvatureRanges,
    findKerbRanges,
    heightAt,
    prepareTrack,
    projectOnTrack,
} from '../../resources/js/game/track.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const PRINT = process.argv.includes('--print');
const CELLS = process.argv.includes('--cells');

/** The racing line: the only prepared-track outputs W3b may change. */
const LINE_FIELDS = new Set(['raceOffset', 'raceCurv']);

/** Every other prepareTrack field of the W2 snapshot. A missing one fails; a new one is reported. */
const CONTRACT_FIELDS = [
    'slug', 'name', 'location', 'length', 'width', 'spacing', 'xs', 'ys', 'zs', 'tx', 'tz', 'nx', 'nz', 'gradient',
    'curvature', 'halfWidths', 'bankSlope', 'vertCurv', 'wallRight', 'wallLeft', 'pitLane', 'count', 'elevationRange',
];

/** Prepared, required, but pinned from the file (LANDMARKS) and not with the contract. */
const LANDMARKS_FIELD = 'landmarks';

/** The keys of a landmarks object: the first three through track.js, the others read from the file itself. */
const LANDMARK_KEYS = ['grandstands', 'buildings', 'trees', 'planted', 'scenery', 'near', 'storeys', 'fill'];

/** [minCurv, minLen] pairs the scene readers and the step-7 tools call curvatureRanges with. */
const RANGE_ARGS = [[0.01, 2], [0.014, 4], [0.02, 3], [0.02, 6], [0.022, 4], [0.035, 2]];

/** Fractions of a segment where bankAt / heightAt are sampled. */
const ALONG = [0, 0.31, 0.62, 0.93];

// Pinned in W3b B0 (04.11.2026) on step7/w3b/snapshot = the W2 snapshot (resources/js/game tree c0bf52ab…, the lab's
// `now`). ITEM: one digest per item over all tracks in index order; TRACK: one per track over all items.
// W6 (22.12.2026): field.landmarks left ITEM, so the 24 TRACK values were printed again on the same track files; the
// other ITEM values are W3b's. LANDMARKS: the raw landmarks object of each file. FILE_REST: SHA-1 of each file with
// the text of that object taken out.
const PINS = {
    ITEM: {
        'field.slug': '31946a0daa3766e8',
        'field.name': '1a649d9fad2abcb5',
        'field.location': '315eeefb4692114f',
        'field.length': '656d59483818e157',
        'field.width': 'c5e9cd027d49c807',
        'field.spacing': 'c3e00bc45c4e32e8',
        'field.xs': '59dd17a365930e78',
        'field.ys': '48fc56fd6019ee79',
        'field.zs': '7a693bd0affc79b8',
        'field.tx': '16b7f4e9462b92e4',
        'field.tz': 'bea9f0116e08b613',
        'field.nx': 'b37ac5afc098b21f',
        'field.nz': '16b7f4e9462b92e4',
        'field.gradient': 'd5f180140460323c',
        'field.curvature': '20b847888d63fb81',
        'field.halfWidths': 'ba6ba5448cb00784',
        'field.bankSlope': 'fbff1e7289ce338d',
        'field.vertCurv': '7410b6eab7d0e2ff',
        'field.wallRight': 'f8829864c8ec99e1',
        'field.wallLeft': 'bcf30b2ed5463ee5',
        'field.pitLane': '726e5b4fb8c67475',
        'field.count': '9977f6edc99fb5ba',
        'field.elevationRange': '47f7ef107465410f',
        'sim.curvatureRanges(0.01,2)': 'a9e7741d10e6046e',
        'track.curvatureRanges(0.01,2)': 'a9e7741d10e6046e',
        'sim.curvatureRanges(0.014,4)': 'ce4e7631a0aaa3aa',
        'track.curvatureRanges(0.014,4)': 'ce4e7631a0aaa3aa',
        'sim.curvatureRanges(0.02,3)': '26c4d0f50bb2476f',
        'track.curvatureRanges(0.02,3)': '26c4d0f50bb2476f',
        'sim.curvatureRanges(0.02,6)': 'c25adccd507ce468',
        'track.curvatureRanges(0.02,6)': 'c25adccd507ce468',
        'sim.curvatureRanges(0.022,4)': 'ed17756752fb06fa',
        'track.curvatureRanges(0.022,4)': 'ed17756752fb06fa',
        'sim.curvatureRanges(0.035,2)': 'e9c7b29dc70e36ef',
        'track.curvatureRanges(0.035,2)': 'e9c7b29dc70e36ef',
        'sim.runoffRanges': '866cb7fc103e55c4',
        'track.findKerbRanges': '9f1e529e15ac0478',
        'track.bankAt': 'bd2aa347eb1b31f6',
        'track.heightAt': '24500bba1fd86282',
        'track.projectOnTrack': '6b91c51d7133669f',
        'race.gridSlot': '37bc0754198dc8cf',
        'constants': '02561388a5dbb441',
    },
    TRACK: {
        monza: '16b1988595beb783',
        spa: 'b3fbab2c996e4b4d',
        silverstone: '79dd80de2bec066a',
        monaco: '4c979097562d664e',
        suzuka: 'e865e9ddee272516',
        red_bull_ring: '5591535ea15712c0',
        zandvoort: '3ea2c45550b91098',
        interlagos: 'a285da2c46e6c3e8',
        bahrain: '3aac7d8225b647a8',
        jeddah: 'da7d28ea56056360',
        albert_park: 'd9e65bfd8af80901',
        shanghai: '1669526a49bb000a',
        miami: 'c0eecf7ce652c14c',
        imola: 'b2f725088d408949',
        catalunya: '5f1abc2ad8d1857b',
        villeneuve: '5a796dde152eed6e',
        hungaroring: 'e0123c43b65cfd4c',
        baku: 'dceb0b11c0cb6534',
        marina_bay: '6deaf566bfb97fb0',
        americas: 'd1071b11224783ad',
        rodriguez: '8cf27d62028e78a6',
        vegas: '283a52509cb096c9',
        losail: '2b0244808546fca6',
        yas_marina: '97a7a1fcaa4a447c',
    },
    LANDMARKS: {
        monza: 'df6aefff217746df',
        spa: '95b4a1a9d868ad55',
        silverstone: 'b1b3971e272e1a98',
        monaco: 'f01e84b5d342eecf',
        suzuka: '7f5a8663d61a5c37',
        red_bull_ring: '9a0cc2fc79af8117',
        zandvoort: 'c6a862dacfee4f3c',
        interlagos: 'c420cafcd2bc964d',
        bahrain: 'e003afad85b6e8f7',
        jeddah: '5e2bbdf042ae4b08',
        albert_park: 'f51d6f9396897740',
        shanghai: 'f911cd3f0cc5c55a',
        miami: '268f7ac53d7a02f1',
        imola: 'afc04d9d21046578',
        catalunya: '6b1252e2dc190705',
        villeneuve: 'e0a37369a74e4bf6',
        hungaroring: 'c8bc405e8e4a6ab5',
        baku: '16410ed1f6f43419',
        marina_bay: '449d44ebef1e72d6',
        americas: '38e7b7c8f130785a',
        rodriguez: '332e66965e21cf1c',
        vegas: 'f07887804576ec35',
        losail: '6db31e931132ab4a',
        yas_marina: 'effe871d305778d4',
    },
    FILE_REST: {
        monza: '87d31e67766c',
        spa: '2fee7a1438a4',
        silverstone: '47c5eeef893d',
        monaco: 'd2a467cd69a4',
        suzuka: 'd7bb66c34c43',
        red_bull_ring: 'be1585d475ad',
        zandvoort: '27636f062055',
        interlagos: '6310c2bac8d5',
        bahrain: '3cc306c16cb1',
        jeddah: 'a723341dc20c',
        albert_park: 'b025568bc0f8',
        shanghai: 'b44aa92d8924',
        miami: '41707df6e83b',
        imola: 'd34e6e3fa197',
        catalunya: 'cb03411463a4',
        villeneuve: 'c46157ac0425',
        hungaroring: 'f028be515c9f',
        baku: 'b1ff73c292c0',
        marina_bay: 'c171bccf5b1b',
        americas: '82dc22f5cf26',
        rodriguez: '33f99882b107',
        vegas: 'c6104a3fb43a',
        losail: 'fce12c530399',
        yas_marina: '07b56abbfcc5',
    },
};

/**
 * Canonical bytes of a value: typed arrays by type and raw bytes, numbers as float64 (so -0 and every bit count),
 * strings as UTF-8, arrays in order, objects by sorted keys.
 *
 * @param {unknown} value
 * @param {import('node:crypto').Hash} hash
 */
function feed(value, hash) {
    if (ArrayBuffer.isView(value)) {
        hash.update(`T${value.constructor.name}:${value.length}:`);
        hash.update(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    } else if (typeof value === 'number') {
        const bytes = new Uint8Array(8);
        new DataView(bytes.buffer).setFloat64(0, value, true);
        hash.update('N');
        hash.update(bytes);
    } else if (typeof value === 'string') {
        hash.update(`S${Buffer.byteLength(value)}:`);
        hash.update(value);
    } else if (typeof value === 'boolean') {
        hash.update(value ? 'B1' : 'B0');
    } else if (value === null) {
        hash.update('Z');
    } else if (value === undefined) {
        hash.update('U');
    } else if (Array.isArray(value)) {
        hash.update(`A${value.length}:`);
        for (const item of value) {
            feed(item, hash);
        }
    } else if (typeof value === 'object') {
        const keys = Object.keys(value).sort();
        hash.update(`O${keys.length}:`);
        for (const key of keys) {
            feed(key, hash);
            feed(value[key], hash);
        }
    } else {
        throw new Error(`cannot digest a ${typeof value}`);
    }
}

const digest = (value) => {
    const hash = createHash('sha256');
    feed(value, hash);
    return hash.digest('hex').slice(0, 16);
};

/**
 * The contract items of one track, as digests.
 *
 * @param {string} slug
 * @returns {{cells: Record<string, string>, landmarks: string, landmarkFaults: string[], fileRest: string, mirrored: boolean, extraFields: string[], missingFields: string[]}}
 */
function cellsOf(slug) {
    const text = readFileSync(join(root, `public/game-tracks/${slug}.json`), 'utf8');
    const data = JSON.parse(text);
    const track = prepareTrack(data, circuitFor(slug));
    const cells = {};
    const missingFields = [...CONTRACT_FIELDS, LANDMARKS_FIELD].filter((field) => !Object.hasOwn(track, field));
    const extraFields = Object.keys(track).filter((field) => !CONTRACT_FIELDS.includes(field) && !LINE_FIELDS.has(field) && field !== LANDMARKS_FIELD);
    for (const field of CONTRACT_FIELDS) {
        cells[`field.${field}`] = digest(track[field]);
    }
    for (const [minCurv, minLen] of RANGE_ARGS) {
        cells[`sim.curvatureRanges(${minCurv},${minLen})`] = digest(simCurvatureRanges(track, minCurv, minLen));
        cells[`track.curvatureRanges(${minCurv},${minLen})`] = digest(trackCurvatureRanges(track, minCurv, minLen));
    }
    cells['sim.runoffRanges'] = digest(runoffRanges(track));
    cells['track.findKerbRanges'] = digest(findKerbRanges(track));

    const { count, spacing } = track;
    const banks = new Float64Array(count * ALONG.length);
    const heights = new Float64Array(count * ALONG.length);
    for (let i = 0; i < count; i++) {
        for (let k = 0; k < ALONG.length; k++) {
            banks[i * ALONG.length + k] = bankAt(track, i, ALONG[k] * spacing);
            heights[i * ALONG.length + k] = heightAt(track, i, ALONG[k] * spacing);
        }
    }
    cells['track.bankAt'] = digest(banks);
    cells['track.heightAt'] = digest(heights);

    // A lattice around the road: on it, at half the half-width, beyond the edge; ahead of the point by 0.37 of a
    // segment. Every tenth sample searches without a hint (the replay's first projection), the rest with one.
    const projections = [];
    let sample = 0;
    for (let i = 0; i < count; i += 3) {
        const half = track.halfWidths[i];
        for (const lateral of [-(half + 4), -0.5 * half, 0, 0.5 * half, half + 4]) {
            const ahead = 0.37 * spacing;
            const x = track.xs[i] + track.tx[i] * ahead + track.nx[i] * lateral;
            const z = track.zs[i] + track.tz[i] * ahead + track.nz[i] * lateral;
            projections.push(projectOnTrack(track, x, z, sample % 10 === 0 ? null : i, {}));
            sample++;
        }
    }
    cells['track.projectOnTrack'] = digest(projections);

    const slots = [];
    for (let k = 0; k <= RACE_OPPONENTS; k++) {
        slots.push(gridSlot(track, k));
    }
    cells['race.gridSlot'] = digest(slots);
    return {
        cells,
        landmarks: digest(data.landmarks),
        landmarkFaults: faultsOf(data.landmarks, circuitFor(slug).treesPlantedFrom).map((fault) => `${slug}: ${fault}`),
        fileRest: createHash('sha1').update(withoutLandmarks(text, slug)).digest('hex').slice(0, 12),
        mirrored: digest(track.landmarks) === digest(mirrored(data.landmarks)),
        extraFields,
        missingFields,
    };
}

/**
 * The file's text with its landmarks object taken out (the key stays).
 *
 * @param {string} text
 * @param {string} slug
 * @returns {string}
 */
function withoutLandmarks(text, slug) {
    const start = text.indexOf('"landmarks":{') + '"landmarks":'.length;
    let depth = 0;
    let quoted = false;
    for (let i = start; i < text.length; i++) {
        const char = text[i];
        if (quoted) {
            if (char === '\\') {
                i++;
            } else if (char === '"') {
                quoted = false;
            }
        } else if (char === '"') {
            quoted = true;
        } else if (char === '{') {
            depth++;
        } else if (char === '}' && --depth === 0) {
            return text.slice(0, start) + text.slice(i + 1);
        }
    }
    throw new Error(`${slug}: no landmarks object in the file`);
}

/**
 * What is wrong with the keys that prepareTrack drops, so that no test of the scene would miss them.
 *
 * `storeys`: '0' + n for a house of n storeys, '#' + n for one that may not pass today's height (mesh.js). `fill`: the
 * seeds of the forest's points that an outline set free, and of those one took (vegetation.js), each list rising.
 * `planted`: [first, last] places in `trees` of the points that vegetation.js picks by themselves.
 *
 * @param {{buildings: Array, trees: Array, storeys?: string, fill?: number[][], planted?: number[][]}} landmarks
 * @param {number} [plantedFrom]  circuits.js treesPlantedFrom
 * @returns {string[]}
 */
function faultsOf(landmarks, plantedFrom) {
    const { buildings, trees, storeys, fill, planted = [] } = landmarks;
    const faults = Object.keys(landmarks).filter((key) => !LANDMARK_KEYS.includes(key)).map((key) => `nobody reads the key ${key}`);
    if (storeys !== undefined && !(storeys.length === buildings.length && /^[#-.0-~]+$/.test(storeys))) {
        faults.push(`storeys has ${storeys.length} characters for ${buildings.length} houses, or one out of range`);
    }
    const rising = (seeds) => Array.isArray(seeds) && seeds.every((seed, k) => Number.isInteger(seed) && seed > (seeds[k - 1] ?? 0));
    if (fill !== undefined && !(fill.length === 2 && fill.every(rising) && !fill[0].some((seed) => fill[1].includes(seed)))) {
        faults.push('fill is not two rising lists of seeds without one in both');
    }
    // Two runs that touch would be one, so each begins at least two places behind the last.
    const inOrder = planted.every(([first, last], k) => first >= (planted[k - 1]?.[1] ?? -2) + 2 && last >= first && last < trees.length);
    if (!inOrder || ('planted' in landmarks && planted.length === 0)) {
        faults.push('planted is not a rising list of runs inside the list of trees');
    }
    if (plantedFrom !== undefined && `${planted.at(-1)}` !== `${plantedFrom},${trees.length - 1}`) {
        faults.push(`circuits.js plants from ${plantedFrom} to ${trees.length - 1}, the file's last run is ${planted.at(-1) ?? 'none'}`);
    }
    return faults;
}

/** What prepareTrack hands the scene: the three lists it knows, north turned to -z. */
function mirrored({ grandstands, buildings, trees }) {
    const flip = (ring) => ring.map(([x, z]) => [x, -z]);
    return { grandstands: grandstands.map(flip), buildings: buildings.map(flip), trees: trees.map(([x, z, s]) => [x, -z, s]) };
}

const index = JSON.parse(readFileSync(join(root, 'public/game-tracks/index.json'), 'utf8')).map((t) => t.slug);
const perTrack = {};
const landmarkPins = {};
const fileRestPins = {};
const notMirrored = [];
const landmarkFaults = [];
const extra = new Set();
const problems = [];
for (const slug of index) {
    const { cells, landmarks, landmarkFaults: faults, fileRest, mirrored: sameAsFile, extraFields, missingFields } = cellsOf(slug);
    perTrack[slug] = cells;
    landmarkPins[slug] = landmarks;
    fileRestPins[slug] = fileRest;
    if (!sameAsFile) {
        notMirrored.push(slug);
    }
    landmarkFaults.push(...faults);
    for (const field of extraFields) {
        extra.add(field);
    }
    for (const field of missingFields) {
        problems.push(`${slug}: the prepared track lost the field ${field}`);
    }
}
const items = Object.keys(perTrack[index[0]]);
const constants = digest({ FRAME_EVERY, RACE_OPPONENTS });
const itemPins = Object.fromEntries(items.map((item) => [item, digest(index.map((slug) => perTrack[slug][item]))]));
itemPins.constants = constants;
const trackPins = Object.fromEntries(index.map((slug) => [slug, digest(items.map((item) => perTrack[slug][item]))]));
const combined = digest([itemPins, trackPins]);
const landmarksCombined = digest(landmarkPins);

if (CELLS) {
    console.log(JSON.stringify({ constants: { FRAME_EVERY, RACE_OPPONENTS }, cells: perTrack, landmarks: landmarkPins, fileRest: fileRestPins }, null, 1));
    process.exit(0);
}
if (PRINT) {
    console.log('const PINS = {\n    ITEM: {');
    for (const [item, hash] of Object.entries(itemPins)) {
        console.log(`        '${item}': '${hash}',`);
    }
    console.log('    },\n    TRACK: {');
    for (const [slug, hash] of Object.entries(trackPins)) {
        console.log(`        ${slug}: '${hash}',`);
    }
    console.log('    },\n    LANDMARKS: {');
    for (const [slug, hash] of Object.entries(landmarkPins)) {
        console.log(`        ${slug}: '${hash}',`);
    }
    console.log('    },\n    FILE_REST: {');
    for (const [slug, hash] of Object.entries(fileRestPins)) {
        console.log(`        ${slug}: '${hash}',`);
    }
    console.log('    },\n};');
    console.log(`\ntrack contract: ${items.length + 1} items x ${index.length} tracks, combined ${combined}; landmarks ${landmarksCombined}`);
    process.exit(0);
}

let checks = 0;
const check = (name, ok, detail) => {
    checks++;
    if (ok) {
        console.log(`✓ ${name}`);
    } else {
        console.log(`✗ ${name}: ${detail}`);
        problems.push(`${name}: ${detail}`);
    }
};
check('the pins exist', Object.keys(PINS.ITEM).length > 0 && Object.keys(PINS.TRACK).length > 0, 'PINS is empty: B0 pins it with --print');
check(
    'the same tracks as when pinned',
    index.length === Object.keys(PINS.TRACK).length && index.every((slug) => slug in PINS.TRACK),
    `index.json has ${index.join(', ')}; pinned ${Object.keys(PINS.TRACK).join(', ')}`,
);
const changedItems = Object.keys(PINS.ITEM).filter((item) => itemPins[item] !== PINS.ITEM[item]);
const changedTracks = Object.keys(PINS.TRACK).filter((slug) => trackPins[slug] !== PINS.TRACK[slug]);
check(
    'every non-line prepared-track field, the range helpers, bankAt / heightAt / projectOnTrack and the grid are bit-identical',
    changedItems.length === 0 && changedTracks.length === 0,
    `changed items: ${changedItems.join(', ') || '-'}; changed tracks: ${changedTracks.join(', ') || '-'} (run --cells on both trees and diff)`,
);
check('no pinned item went missing', Object.keys(PINS.ITEM).every((item) => item in itemPins), 'an item of the pins is no longer computed');
const changedRest = index.filter((slug) => fileRestPins[slug] !== PINS.FILE_REST[slug]);
check(
    'outside its landmarks object every track file is byte for byte the pinned one',
    changedRest.length === 0,
    `changed files: ${changedRest.join(', ')} (only game:build-landmarks may write these files)`,
);
const changedLandmarks = index.filter((slug) => landmarkPins[slug] !== PINS.LANDMARKS[slug]);
check(
    'the landmarks objects are the pinned ones',
    changedLandmarks.length === 0,
    `changed: ${changedLandmarks.join(', ')} (after a deliberate game:build-landmarks take LANDMARKS from --print; every other pin must stay)`,
);
check('the prepared track carries the landmarks with z mirrored and nothing else changed', notMirrored.length === 0, `differs on ${notMirrored.join(', ')}`);
check('the landmarks objects hold known keys in the form their readers count on', landmarkFaults.length === 0, landmarkFaults.join('; '));
if (extra.size > 0) {
    console.log(`  new prepared-track fields (allowed): ${[...extra].join(', ')}`);
}
if (problems.length > 0) {
    console.log(`\nTRACK CONTRACT BROKEN (${problems.length}):\n  ${problems.join('\n  ')}`);
    console.log('Only raceOffset and raceCurv may change (W3b rule 5). Revert the change, or take it to the lead.');
    process.exit(1);
}
console.log(`Track contract: ${checks} checks, ${items.length + 1} items x ${index.length} tracks, combined ${combined}; landmarks ${landmarksCombined}.`);
