/**
 * Self-test that pins the data the simulation reads (step 7, critic C1.9).
 *
 *   node scripts/game/sim-data-digest-selftest.mjs           the gate (every wave)
 *   node scripts/game/sim-data-digest-selftest.mjs --print   print the PINS entry for the current data
 *
 * Why it exists: the server accepts a lap or a race only when its Node replay
 * (validate-lap.mjs, validate-race.mjs) is bit-exact with the browser, and
 * both sides build the track from the same data: the geometry in
 * public/game-tracks/{slug}.json and the sim-read fields of
 * resources/js/game/circuits.js. The anti-cheat code (sim, physics,
 * collisions, race, autopilot, track, random, dmath) has its own selftests,
 * but these two data sets are also edited for looks (colours, look, dressing,
 * landmarks). One edit to a run-off type, a width zone, a banking zone or a
 * point silently changes every replay: honest laps recorded on the old data
 * are rejected, ghosts and „Цел" drift, and the boards mix two tracks under
 * one SIM_VERSION.
 *
 * The rule it enforces: sim-read data changes only together with a
 * SIM_VERSION bump (sim.js). The bump makes the server reject traces of the
 * old data (validate-lap.mjs and validate-race.mjs compare trace.v; a race
 * trace carries SIM_VERSION too, race.js encodeRaceTrace) and
 * config/game.php `sim_version` starts a fresh season. Then add a PINS entry
 * for the new version from `--print` and regenerate the ghosts and fixtures
 * (build-ghosts.mjs, make-fixture.mjs, make-race-fixture.mjs).
 * The only exception: while the current SIM_VERSION is unreleased (SIM 4
 * until the step-7 release), the sim & race wave (W3, the only wave that may
 * touch the anti-cheat set) may re-pin the current entry in place, together
 * with that same regeneration. No other wave edits PINS or the field lists.
 *
 * Checks:
 *   1. the track files, index.json and circuits.js describe the same tracks:
 *      each {slug}.json names its own slug, index.json lists exactly these
 *      slugs with the same length (StoreGameLapRequest's plausibility floor
 *      reads it), and every slug has its own circuits.js entry (a missing one
 *      falls back to DEFAULT_STYLE without a word);
 *   2. the field lists below are exactly what the deterministic path reads:
 *      a static scan of its sources (property reads and destructuring, also
 *      through a local alias such as `const c = this.circuit`; a read the
 *      scan cannot name, such as `circuit[key]`, a spread, `in` or
 *      Object.keys(circuit), fails outright) plus a dynamic probe (Proxies
 *      around the circuit, the track JSON and the prepared track while a
 *      race, a solo run and a run-off excursion drive on three tracks; the
 *      probe must reach every surface branch, so a probe that stops reaching
 *      the tick-time circuit read fails instead of passing blind). A new read
 *      fails here until it is classified, so "every sim-read field" stays
 *      true when the sim changes; the module list must match dmath-selftest's
 *      DETERMINISTIC_MODULES;
 *   3. per track, a digest of its circuits.js sim fields and one of its track
 *      JSON sim fields equal the pins of the current SIM_VERSION.
 *
 * The parsed values are hashed, not the file bytes: reformatting a JSON file
 * or editing names, landmarks, colours, look, dressing or any other field the
 * sim does not read never trips it. A number is hashed by its shortest
 * round-trip text (and -0 as such), so the digest sees every bit of the
 * float64. An absent field and a field set to undefined hash alike (the sim
 * reads both the same way); an empty array does not hash like an absent one.
 *
 * Exits 1 when a check fails.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CIRCUITS } from '../../resources/js/game/circuits.js';
import { createRace, gridRace, stepRace } from '../../resources/js/game/race.js';
import { SIM_VERSION, createSim, createSimFromData, soloSpawnIndex } from '../../resources/js/game/sim.js';
import { prepareTrack } from '../../resources/js/game/track.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const GAME_DIR = join(ROOT, 'resources', 'js', 'game');
const TRACKS_DIR = join(ROOT, 'public', 'game-tracks');
const PRINT = process.argv.includes('--print');

/**
 * circuits.js fields the deterministic path reads: track.js builds the width
 * zones, the banking, the pit lane and the walls (collisions) from them, and
 * sim.js reads runoff for the run-off surfaces.
 */
const CIRCUIT_SIM_FIELDS = ['banking', 'pitSide', 'runoff', 'streetWalls', 'widthProfile'];

/**
 * Track JSON fields that reach the simulation. `points` carry the elevation
 * as y ([x, y, z]; a legacy [x, z] is flat); slug picks the circuit and seeds
 * the race; length scales progress, timing points and the bots' gaps.
 * elevation_range and max_slope are build metadata nobody in the sim reads
 * (track.js derives elevationRange from the points).
 */
const TRACK_SIM_FIELDS = ['length', 'points', 'slug', 'spacing', 'width'];

/**
 * Track JSON fields prepareTrack copies onto the Track for the scene only,
 * with the Track property each one lands on. The deterministic path must not
 * read those properties; if it starts to, the field moves to TRACK_SIM_FIELDS.
 */
const TRACK_SCENE_FIELDS = { landmarks: 'landmarks', location: 'location', name: 'name' };

/**
 * The deterministic path (dmath-selftest.mjs DETERMINISTIC_MODULES without
 * circuits.js, which is the data itself).
 */
const DETERMINISTIC_MODULES = ['autopilot.js', 'collisions.js', 'dmath.js', 'physics.js', 'race.js', 'random.js', 'sim.js', 'track.js'];

/** Modules that receive the raw track JSON (prepareTrack, createSimFromData). */
const TRACK_JSON_MODULES = ['sim.js', 'track.js'];

/**
 * The dynamic probe's tracks: gravel run-off with a width zone (Monza),
 * banking and a narrow zone (Zandvoort), street walls without run-off (Las
 * Vegas). Steps are 120 Hz ticks.
 *
 * The race and the solo run never reach a run-off zone (they leave the
 * asphalt only onto grass), and the run-off branch of Simulation.tick holds
 * the only circuit read made while the car drives. So the probe also starts
 * a car at rest in the first run-off zone at least PROBE_ZONE_MIN_POINTS
 * long and drives it out at full lock, once each way (the zone's side need
 * not be known): from rest it leaves the asphalt in about 1.5 s.
 */
const PROBE_TRACKS = ['monza', 'zandvoort', 'vegas'];
const PROBE_RACE_TICKS = 2400;
const PROBE_SOLO_TICKS = 1800;
const PROBE_EXCURSION_TICKS = 360;
const PROBE_ZONE_MIN_POINTS = 24;

/**
 * Pinned digests per SIM_VERSION, per track: the circuits.js sim fields and
 * the track JSON sim fields (sha256 of the canonical form, first 16 hex).
 * See the header for who may change this table and when.
 *
 * SIM 4 was pinned on 19.10.2026 (step 7, W0) from the working tree, whose
 * sim-read data equals that of commit 710dfe5 (SIM 3): the SIM 4 bump changed
 * the rules, not the tracks. Data digest 5a404c510a2ad693.
 */
const PINS = {
    4: {
        albert_park: { circuit: '6eb51cd1747e3db4', track: '9614900445a844ad' },
        americas: { circuit: '6eb51cd1747e3db4', track: 'f2000d09a9fbbe6b' },
        bahrain: { circuit: '6eb51cd1747e3db4', track: 'd1c5a8fce9924ed1' },
        baku: { circuit: 'c29c9dfa2bd6d001', track: '377f49d18201fd2d' },
        catalunya: { circuit: 'deb3aa3ae53a38db', track: '57b8c18b11df21df' },
        hungaroring: { circuit: 'deb3aa3ae53a38db', track: '44d3ce6d0407b712' },
        imola: { circuit: 'deb3aa3ae53a38db', track: '008239789c20158f' },
        interlagos: { circuit: 'f1050a2f5f557308', track: '7779c6c9e2161feb' },
        jeddah: { circuit: 'c29c9dfa2bd6d001', track: '9f7dcf826dc07213' },
        losail: { circuit: 'deb3aa3ae53a38db', track: '49ebe53a2af080d3' },
        marina_bay: { circuit: 'c29c9dfa2bd6d001', track: '2acb6894de7e9901' },
        miami: { circuit: '6eb51cd1747e3db4', track: 'f7948c16af9c963a' },
        monaco: { circuit: 'c29c9dfa2bd6d001', track: '861b1fd29125e4a1' },
        monza: { circuit: 'd4f6afb8c99e29a9', track: 'cf6a9096c7bd0427' },
        red_bull_ring: { circuit: 'deb3aa3ae53a38db', track: '170d4bd2853cfe1c' },
        rodriguez: { circuit: '6eb51cd1747e3db4', track: '187be022f07dee2d' },
        shanghai: { circuit: '6eb51cd1747e3db4', track: '2ed58ac45cc2331e' },
        silverstone: { circuit: '6eb51cd1747e3db4', track: '13bef29f0e906fce' },
        spa: { circuit: 'deb3aa3ae53a38db', track: 'fe52ccb9c02c0368' },
        suzuka: { circuit: '02f5bef6479d3d1d', track: '2f2e78c57f0bab2b' },
        vegas: { circuit: 'c29c9dfa2bd6d001', track: '1f80a1e8e25d0336' },
        villeneuve: { circuit: '780ccc1ad7a6b172', track: '7f512b4b66724da6' },
        yas_marina: { circuit: '6eb51cd1747e3db4', track: '293f5befbc595e98' },
        zandvoort: { circuit: '5b0c5dc09c992b2d', track: 'cb722136c09a6d42' },
    },
};

// ── Hashing ──────────────────────────────────────────────────────────────

/**
 * Canonical text of a JSON-like value: object keys sorted, undefined members
 * dropped, numbers as their shortest round-trip text (-0 kept), strings
 * JSON-quoted. Anything else (functions, class instances) is a mistake in
 * the field lists and throws.
 *
 * @param {unknown} value
 * @returns {string}
 */
function canonical(value) {
    if (value === null) {
        return 'n';
    }
    switch (typeof value) {
        case 'undefined':
            return 'u'; // an array hole; object members that are undefined are dropped
        case 'boolean':
            return value ? 'T' : 'F';
        case 'number':
            return Object.is(value, -0) ? '-0' : String(value);
        case 'string':
            return JSON.stringify(value);
        case 'object': {
            if (Array.isArray(value)) {
                return `[${Array.from(value, canonical).join(',')}]`;
            }
            const proto = Object.getPrototypeOf(value);
            if (proto !== Object.prototype && proto !== null) {
                throw new TypeError(`cannot hash a ${proto?.constructor?.name ?? 'foreign'} object`);
            }
            const members = Object.keys(value)
                .filter((key) => value[key] !== undefined)
                .sort()
                .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`);

            return `{${members.join(',')}}`;
        }
        default:
            throw new TypeError(`cannot hash a ${typeof value}`);
    }
}

/**
 * @param {object} source
 * @param {string[]} fields
 * @returns {object}
 */
function pick(source, fields) {
    const picked = {};
    for (const field of fields) {
        if (source[field] !== undefined) {
            picked[field] = source[field];
        }
    }

    return picked;
}

/**
 * @param {'circuit'|'track'} kind
 * @param {object} picked
 * @returns {string}
 */
function digest(kind, picked) {
    return createHash('sha256').update(`padok-sim-data:${kind}:1\n${canonical(picked)}`).digest('hex').slice(0, 16);
}

// ── Inputs ───────────────────────────────────────────────────────────────

const trackFiles = readdirSync(TRACKS_DIR)
    .filter((file) => file.endsWith('.json') && file !== 'index.json')
    .sort();
/** @type {Map<string, object>} slug (from the file name) → parsed JSON */
const tracks = new Map(trackFiles.map((file) => [file.slice(0, -'.json'.length), JSON.parse(readFileSync(join(TRACKS_DIR, file), 'utf8'))]));
const catalogue = JSON.parse(readFileSync(join(TRACKS_DIR, 'index.json'), 'utf8'));

// ── Harness ──────────────────────────────────────────────────────────────

let checks = 0;
const failures = [];
const check = (name, fn) => {
    try {
        fn();
        checks++;
        console.log(`✓ ${name}`);
    } catch (error) {
        failures.push(name);
        console.error(`✗ ${name}\n  ${error.message.replaceAll('\n', '\n  ')}`);
    }
};

const sorted = (set) => [...set].sort();

// ── 1. One set of tracks ─────────────────────────────────────────────────

check('every track JSON names its own slug, index.json lists the same tracks and lengths, every slug has a circuits.js entry', () => {
    assert.ok(tracks.size > 0, `no track JSON in ${TRACKS_DIR}`);
    const problems = [];
    for (const [slug, data] of tracks) {
        if (data.slug !== slug) {
            problems.push(`${slug}.json names slug '${data.slug}'`);
        }
        if (!Object.hasOwn(CIRCUITS, slug)) {
            problems.push(`${slug}: no circuits.js entry (circuitFor falls back to DEFAULT_STYLE)`);
        }
    }
    assert.ok(Array.isArray(catalogue), 'index.json is not a list');
    const listed = new Map(catalogue.map((entry) => [entry.slug, entry]));
    if (listed.size !== catalogue.length) {
        problems.push('index.json lists a slug twice');
    }
    for (const slug of tracks.keys()) {
        if (!listed.has(slug)) {
            problems.push(`${slug}: missing from index.json`);
        } else if (listed.get(slug).length !== tracks.get(slug).length) {
            problems.push(`${slug}: index.json length ${listed.get(slug).length} ≠ ${slug}.json length ${tracks.get(slug).length}`);
        }
    }
    for (const slug of listed.keys()) {
        if (!tracks.has(slug)) {
            problems.push(`${slug}: in index.json without ${slug}.json`);
        }
    }
    assert.deepEqual(problems, []);
});

// ── 2. The field lists are exactly what the sim reads ────────────────────

/**
 * The code of a module without comments and quoted strings (template
 * literals stay: their ${…} parts are code). Strings go first in the same
 * pass, so a '//' inside a string is not a comment.
 *
 * @param {string} source
 * @returns {string}
 */
function codeOnly(source) {
    return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, (match) =>
        match[0] === '/' ? ' ' : "''"
    );
}

/**
 * Property names read from the given identifiers: `name.prop`, `name?.prop`
 * (also `this.name.prop`, `x.name.prop`) and `const { a, b: c } = name`.
 *
 * @param {string} code
 * @param {string[]} names
 * @returns {Set<string>}
 */
function propertyReads(code, names) {
    const alternatives = names.join('|');
    const found = new Set();
    for (const match of code.matchAll(new RegExp(`\\b(?:${alternatives})\\s*\\??\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))) {
        found.add(match[1]);
    }
    for (const match of code.matchAll(new RegExp(`\\{([^{}]*)\\}\\s*=\\s*(?:this\\.)?(?:${alternatives})\\b`, 'g'))) {
        for (const part of match[1].split(',')) {
            const key = part.split(/[:=]/)[0].trim();
            if (/^[A-Za-z_$][\w$]*$/.test(key)) {
                found.add(key);
            }
        }
    }

    return found;
}

/**
 * Lookahead after a watched name: the whole object, not one of its fields
 * (`circuit.runoff`), a computed member (`circuit[key]`) or a call
 * (`circuitFor(…)` never matches: the name ends at a word boundary).
 */
const WHOLE_OBJECT = String.raw`\b(?!\s*(?:\?\.|\.|\[|\())`;

/**
 * The names plus every binding that holds one of them as a whole object:
 * `const c = this.circuit`, `this.cfg = circuit`, `s = player.circuit`
 * (an alias of an alias too). The scan then reads `c.runoff` like
 * `circuit.runoff`. Function parameters under another name are not followed;
 * the dynamic probe covers those on the paths it drives.
 *
 * @param {string} code
 * @param {string[]} names
 * @returns {string[]}
 */
function withAliases(code, names) {
    const all = new Set(names);
    for (let size = 0; size !== all.size; ) {
        size = all.size;
        const pattern = new RegExp(
            String.raw`(?<![\w$])([A-Za-z_$][\w$]*)\s*=(?![=>])\s*(?:[A-Za-z_$][\w$]*\s*\??\.\s*)*(?:${[...all].join('|')})${WHOLE_OBJECT}`,
            'g'
        );
        for (const match of code.matchAll(pattern)) {
            all.add(match[1]);
        }
    }

    return [...all];
}

/**
 * Reads of the names that the property scan cannot name: a computed member
 * (codeOnly blanks the string in `circuit['trees']`), a spread, `in` (also
 * for-in) and the whole object handed to Object.*, Reflect.*,
 * JSON.stringify or structuredClone.
 *
 * @param {string} code
 * @param {string[]} names
 * @returns {string[]} the offending snippets
 */
function opaqueReads(code, names) {
    const alternatives = names.join('|');
    const whole = String.raw`(?:this\s*\.\s*)?(?:${alternatives})${WHOLE_OBJECT}`;
    const patterns = [
        String.raw`\b(?:${alternatives})\s*(?:\?\.\s*)?\[`,
        String.raw`\.\.\.\s*${whole}`,
        String.raw`\bin\s+${whole}`,
        String.raw`\b(?:Object|Reflect)\s*\.\s*[A-Za-z]+\s*\(\s*(?:[^()]*,\s*)?${whole}`,
        String.raw`\b(?:JSON\s*\.\s*stringify|structuredClone)\s*\(\s*${whole}`,
    ];
    const found = [];
    for (const pattern of patterns) {
        for (const match of code.matchAll(new RegExp(pattern, 'g'))) {
            found.push(match[0].replace(/\s+/g, ' '));
        }
    }

    return found;
}

/**
 * Where the probe's run-off excursion starts: two points into the first run
 * of at least PROBE_ZONE_MIN_POINTS consecutive points with a run-off zone
 * on either side, or null when the circuit has no such run.
 *
 * @param {Uint8Array} runoffSide Simulation.runoffSide (bit flags per point)
 * @returns {number|null}
 */
function excursionSpawn(runoffSide) {
    let run = 0;
    for (let index = 0; index < runoffSide.length; index++) {
        run = runoffSide[index] !== 0 ? run + 1 : 0;
        if (run === PROBE_ZONE_MIN_POINTS) {
            return index - PROBE_ZONE_MIN_POINTS + 3;
        }
    }

    return null;
}

/**
 * A Proxy that records every string key read through it; an enumeration
 * of the keys records '*'.
 *
 * @template {object} T
 * @param {T} target
 * @param {Set<string>} seen
 * @returns {T}
 */
function recording(target, seen) {
    return new Proxy(target, {
        get(object, key, receiver) {
            if (typeof key === 'string') {
                seen.add(key);
            }

            return Reflect.get(object, key, receiver);
        },
        has(object, key) {
            if (typeof key === 'string') {
                seen.add(key);
            }

            return Reflect.has(object, key);
        },
        ownKeys(object) {
            seen.add('*');

            return Reflect.ownKeys(object);
        },
    });
}

const staticReads = { circuit: new Set(), trackProps: new Set(), trackJson: new Set() };
const dynamicReads = { circuit: new Set(), trackProps: new Set(), trackJson: new Set() };

check('the deterministic module list matches dmath-selftest.mjs', () => {
    const source = readFileSync(join(ROOT, 'scripts', 'game', 'dmath-selftest.mjs'), 'utf8');
    const listed = source.match(/const DETERMINISTIC_MODULES = \[([^\]]*)\]/);
    assert.ok(listed, 'DETERMINISTIC_MODULES not found in dmath-selftest.mjs');
    const theirs = [...listed[1].matchAll(/'([^']+)'/g)].map((match) => match[1]).sort();
    assert.deepEqual(theirs, [...DETERMINISTIC_MODULES, 'circuits.js'].sort(), 'scan the module dmath-selftest guards too');
});

check('static scan: the deterministic sources read the circuit and track data only by field name', () => {
    const opaque = [];
    for (const module of DETERMINISTIC_MODULES) {
        const code = codeOnly(readFileSync(join(GAME_DIR, module), 'utf8'));
        const circuitNames = withAliases(code, ['circuit', 'style']);
        propertyReads(code, circuitNames).forEach((key) => staticReads.circuit.add(key));
        opaqueReads(code, circuitNames).forEach((snippet) => opaque.push(`${module}: ${snippet}`));
        propertyReads(code, withAliases(code, ['track'])).forEach((key) => staticReads.trackProps.add(key));
        if (TRACK_JSON_MODULES.includes(module)) {
            const jsonNames = withAliases(code, ['data', 'trackData']);
            propertyReads(code, jsonNames).forEach((key) => staticReads.trackJson.add(key));
            opaqueReads(code, jsonNames).forEach((snippet) => opaque.push(`${module}: ${snippet}`));
        }
    }
    assert.ok(staticReads.circuit.has('runoff') && staticReads.trackJson.has('points'), 'the scan found nothing: the patterns are stale');
    assert.deepEqual(opaque, [], 'read each circuit / track JSON field by name (circuit.x), so the scan can classify it');
});

/**
 * Per probe track: every offSurface its solo and excursion cars saw, and the
 * run-off surface the sim drives on there (null without run-off physics).
 *
 * @type {Map<string, {seen: Set<string>, runoff: string|null}>}
 */
const probeSurfaces = new Map();

check(`dynamic probe: a race (${PROBE_RACE_TICKS} ticks), a solo run (${PROBE_SOLO_TICKS}) and a run-off excursion (2 × ${PROBE_EXCURSION_TICKS}) on ${PROBE_TRACKS.join(', ')} read only the classified fields`, () => {
    for (const slug of PROBE_TRACKS) {
        const data = tracks.get(slug);
        assert.ok(data, `${slug}.json is missing`);
        // The server's entry point: createSimFromData reads the JSON itself.
        createSimFromData(recording(data, dynamicReads.trackJson));

        const circuit = recording(CIRCUITS[slug], dynamicReads.circuit);
        const track = recording(prepareTrack(recording(data, dynamicReads.trackJson), circuit), dynamicReads.trackProps);

        const race = createRace(createSim(track, circuit));
        gridRace(race);
        const flatOut = { steer: 0, throttle: 1, brake: 0 };
        for (let tick = 0; tick < PROBE_RACE_TICKS; tick++) {
            stepRace(race, flatOut);
        }

        const seen = new Set();
        const solo = createSim(track, circuit);
        solo.reset(false, soloSpawnIndex(track));
        const drift = { steer: 0.15, throttle: 1, brake: 0 };
        for (let tick = 0; tick < PROBE_SOLO_TICKS; tick++) {
            solo.tick(drift);
            if (solo.offSurface !== null) {
                seen.add(solo.offSurface);
            }
        }

        const excursion = createSim(track, circuit);
        const spawn = excursionSpawn(excursion.runoffSide);
        if (spawn !== null) {
            for (const steer of [-1, 1]) {
                excursion.reset(false, spawn);
                const fullLock = { steer, throttle: 1, brake: 0 };
                for (let tick = 0; tick < PROBE_EXCURSION_TICKS; tick++) {
                    excursion.tick(fullLock);
                    if (excursion.offSurface !== null) {
                        seen.add(excursion.offSurface);
                    }
                }
            }
        }
        probeSurfaces.set(slug, { seen, runoff: excursion.runoffPhysics ? CIRCUITS[slug].runoff : null });
    }
    assert.ok(dynamicReads.circuit.has('runoff') && dynamicReads.trackProps.has('xs'), 'the probe saw nothing: the Proxies were bypassed');
});

check('the dynamic probe reached every surface branch: grass on each probe track, run-off where the circuit has run-off physics', () => {
    const missing = PROBE_TRACKS.filter((slug) => !probeSurfaces.has(slug)).map((slug) => `${slug}: the probe did not finish`);
    for (const [slug, { seen, runoff }] of probeSurfaces) {
        for (const surface of runoff === null ? ['grass'] : ['grass', runoff]) {
            if (!seen.has(surface)) {
                missing.push(`${slug}: never on ${surface} (saw ${sorted(seen).join(', ') || 'nothing'})`);
            }
        }
    }
    if (![...probeSurfaces.values()].some(({ runoff }) => runoff !== null)) {
        missing.push('no probe track has run-off physics: add one to PROBE_TRACKS');
    }
    assert.deepEqual(
        missing,
        [],
        'a branch the probe does not drive can read the circuit unseen: move the excursion (excursionSpawn, PROBE_EXCURSION_TICKS) until it reaches the surface again'
    );
});

check('the circuits.js field list is exactly what the sim reads', () => {
    const read = new Set([...staticReads.circuit, ...dynamicReads.circuit]);
    assert.ok(!read.has('*'), 'the deterministic path enumerates a circuit: every field would be sim data');
    const unclassified = sorted(read).filter((key) => !CIRCUIT_SIM_FIELDS.includes(key));
    const unread = CIRCUIT_SIM_FIELDS.filter((key) => !read.has(key));
    assert.deepEqual(
        { unclassified, unread },
        { unclassified: [], unread: [] },
        'classify the new read in CIRCUIT_SIM_FIELDS (or drop the unread one) and re-pin under the rule in the header'
    );
});

check('the track JSON field lists are exactly what the sim reads; scene-only fields stay out of the sim', () => {
    const read = new Set([...staticReads.trackJson, ...dynamicReads.trackJson]);
    assert.ok(!read.has('*'), 'the deterministic path enumerates the track JSON: every field would be sim data');
    const scene = Object.keys(TRACK_SCENE_FIELDS);
    const unclassified = sorted(read).filter((key) => !TRACK_SIM_FIELDS.includes(key) && !scene.includes(key));
    const unread = TRACK_SIM_FIELDS.filter((key) => !read.has(key));
    const props = new Set([...staticReads.trackProps, ...dynamicReads.trackProps]);
    const sceneReadBySim = scene.filter((key) => props.has(TRACK_SCENE_FIELDS[key]));
    assert.deepEqual(
        { unclassified, unread, sceneReadBySim },
        { unclassified: [], unread: [], sceneReadBySim: [] },
        'classify the field (TRACK_SIM_FIELDS or TRACK_SCENE_FIELDS) and re-pin under the rule in the header'
    );
});

// ── 3. The digests ───────────────────────────────────────────────────────

/** @type {Record<string, {circuit: string, track: string}>} */
const current = {};
for (const [slug, data] of tracks) {
    current[slug] = {
        circuit: digest('circuit', pick(CIRCUITS[slug] ?? {}, CIRCUIT_SIM_FIELDS)),
        track: digest('track', pick(data, TRACK_SIM_FIELDS)),
    };
}
const combined = createHash('sha256')
    .update(Object.keys(current).sort().map((slug) => `${slug}:${current[slug].circuit}:${current[slug].track}`).join('\n'))
    .digest('hex')
    .slice(0, 16);

if (PRINT) {
    if (failures.length > 0) {
        console.error(`Not printing: ${failures.length} check(s) failed, the field lists are not trustworthy.`);
        process.exit(1);
    }
    console.log(`\n    ${SIM_VERSION}: {`);
    for (const slug of Object.keys(current).sort()) {
        console.log(`        ${slug}: { circuit: '${current[slug].circuit}', track: '${current[slug].track}' },`);
    }
    console.log('    },');
    console.log(`\nSIM ${SIM_VERSION} data digest: ${combined}`);
    process.exit(0);
}

check(`every track's sim-read data equals the SIM ${SIM_VERSION} pins`, () => {
    const pinned = PINS[SIM_VERSION];
    assert.ok(
        pinned && Object.keys(pinned).length > 0,
        `no pins for SIM_VERSION ${SIM_VERSION}: run with --print and add the entry to PINS (see the header)`
    );
    const problems = [];
    for (const slug of Object.keys(current).sort()) {
        const pin = pinned[slug];
        if (!pin) {
            problems.push(`${slug}: new track without a pin (no trace can exist for it yet: add its --print line, no bump needed)`);
            continue;
        }
        if (pin.circuit !== current[slug].circuit) {
            problems.push(`${slug}: circuits.js ${CIRCUIT_SIM_FIELDS.join('/')} changed (${pin.circuit} → ${current[slug].circuit})`);
        }
        if (pin.track !== current[slug].track) {
            problems.push(`${slug}: public/game-tracks/${slug}.json ${TRACK_SIM_FIELDS.join('/')} changed (${pin.track} → ${current[slug].track})`);
        }
    }
    for (const slug of Object.keys(pinned)) {
        if (!current[slug]) {
            problems.push(`${slug}: pinned but its track JSON is gone`);
        }
    }
    assert.deepEqual(
        problems,
        [],
        'sim-read data changed without a SIM_VERSION bump. Revert it, or bump SIM_VERSION (W3 only while the version is unreleased: re-pin in place), regenerate ghosts and fixtures, then --print'
    );
});

if (failures.length > 0) {
    console.error(`СЕЛФТЕСТ: ${failures.length} failed: ${failures.join('; ')}`);
    process.exit(1);
}
console.log(`СЕЛФТЕСТ ОК: sim data digest, ${checks} checks, ${tracks.size} tracks, SIM ${SIM_VERSION} data ${combined}.`);
