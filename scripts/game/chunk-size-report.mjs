/**
 * Size report of the /game chunks, measured exactly as GamePageTest measures
 * them: raw bytes and PHP `gzencode(…, 9)`.
 *
 *   node scripts/game/chunk-size-report.mjs [--build=<dir>] [--modules] [--top=40]
 *                                           [--save=<report.json>] [--compare=<report.json>]
 *   node scripts/game/chunk-size-report.mjs --selftest   (in npm run test:game)
 *
 * Why PHP: Node's zlib (Chromium's fork) reads the same Game chunk about
 * 3.6 KB higher than PHP's gzencode-9, which is what the ceiling test uses. A
 * report on another compressor makes a wave chase bytes that do not exist.
 * PHP_BINARY picks the interpreter (default: `php` on PATH).
 *
 * Without options: the lazy Game chunk, the /game page chunk and the lazy
 * chunks the Game chunk loads (with the engine worklet, an asset of it), with
 * the ceilings and headroom read from tests/Feature/Game/GamePageTest.php
 * (the lazy ones from its $lazyCeilings table, step 7 W2 lead call B8). --build (or GAME_BUILD_DIR) points at
 * another client build than public/build; measure a FRESH build of the tree
 * (`npx vite build`), public/build may be older than the sources.
 *
 * --modules attributes the Game chunk's bytes to its source modules through a
 * source map: the build's own `.map` when it has one, otherwise a scratch
 * build of the tree with hidden source maps (a few minutes; same bytes as a
 * plain build, and the report says when the measured chunk differs, i.e. the
 * tree changed since).
 * Per module: raw bytes of its minified code and the gzip-9 of those bytes on
 * their own. The per-module gzip sum exceeds the chunk's (modules compress
 * better together), so compare a module with itself across builds, not with
 * the chunk total. --save writes the numbers, --compare prints the change
 * against a saved report, largest gzip change first.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseArgs, ROOT } from './perf-capture.mjs';

const PAGE_KEY = 'resources/js/Pages/Game/Index.vue';
const GAME_CHUNK_KEY = /^_Game-[\w-]+\.js$/;
const TEST_FILE = join(ROOT, 'tests', 'Feature', 'Game', 'GamePageTest.php');
const WORKLET_KEY = 'resources/js/game/engineWorklet.js';
const PHP = process.env.PHP_BINARY ?? 'php';

/**
 * gzip-9 sizes of many buffers in one PHP process (gzencode, as the test).
 * The buffers go through a length-prefixed temp file, not stdin, so nothing
 * on Windows can translate line endings on the way.
 *
 * @param {Buffer[]} buffers
 * @returns {number[]}
 */
export function phpGzipSizes(buffers) {
    if (buffers.length === 0) {
        return [];
    }
    const dir = mkdtempSync(join(tmpdir(), 'padok-chunk-size-'));
    try {
        const file = join(dir, 'blobs.bin');
        const parts = [];
        for (const buffer of buffers) {
            const header = Buffer.alloc(4);
            header.writeUInt32BE(buffer.length);
            parts.push(header, buffer);
        }
        writeFileSync(file, Buffer.concat(parts));
        const code = [
            '$data = file_get_contents($argv[1]);',
            '$offset = 0; $sizes = [];',
            'while ($offset < strlen($data)) {',
            "    $length = unpack('N', substr($data, $offset, 4))[1]; $offset += 4;",
            '    $sizes[] = strlen(gzencode(substr($data, $offset, $length), 9)); $offset += $length;',
            '}',
            'echo json_encode($sizes);',
        ].join(' ');
        const run = spawnSync(PHP, ['-r', code, '--', file], { encoding: 'utf8', maxBuffer: 1 << 24 });
        if (run.error) {
            throw new Error(`cannot run PHP (${PHP}): ${run.error.message}. Set PHP_BINARY to php.exe.`);
        }
        if (run.status !== 0) {
            throw new Error(`PHP gzencode failed (${run.status}): ${run.stderr || run.stdout}`);
        }
        const sizes = JSON.parse(run.stdout);
        if (!Array.isArray(sizes) || sizes.length !== buffers.length) {
            throw new Error(`PHP returned ${run.stdout.slice(0, 200)}`);
        }

        return sizes;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * The /game page chunk, the lazy Game chunk (found as GamePageTest finds it:
 * the page's one `_Game-*.js` dynamic import), the Game chunk's own lazy
 * chunks and the lazy chunks of those, as manifest entries with their files.
 *
 * @param {string} buildDir
 * The engine worklet (engineWorklet.js?url) is an asset of the Game chunk
 * under its source key; it is measured with the lazy chunks.
 *
 * @returns {{page: {key: string, file: string}, game: {key: string, file: string}, lazy: {key: string, file: string}[]}}
 */
export function findGameChunks(buildDir) {
    const manifestPath = join(buildDir, 'manifest.json');
    if (!existsSync(manifestPath)) {
        throw new Error(`no client build at ${buildDir} (run npx vite build)`);
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const page = manifest[PAGE_KEY];
    if (!page) {
        throw new Error(`${PAGE_KEY} is not in ${manifestPath}`);
    }
    const gameKeys = (page.dynamicImports ?? []).filter((key) => GAME_CHUNK_KEY.test(key));
    if (gameKeys.length !== 1) {
        throw new Error(`expected one _Game-*.js dynamic import of the page, found ${gameKeys.length}`);
    }
    const gameKey = gameKeys[0];
    const parts = (key) => (manifest[key].dynamicImports ?? []).filter((part) => manifest[part]?.file);
    // Its lazy parts and theirs, each once: raceLife loads the rain, carFinish the night picture and the driver.
    const lazy = [...new Set(parts(gameKey).flatMap((key) => [key, ...parts(key)]))].map((key) => ({ key, file: manifest[key].file }));
    const worklet = manifest[WORKLET_KEY]?.file;
    if (worklet && (manifest[gameKey].assets ?? []).includes(worklet)) {
        lazy.push({ key: WORKLET_KEY, file: worklet });
    }

    return {
        page: { key: PAGE_KEY, file: page.file },
        game: { key: gameKey, file: manifest[gameKey].file },
        lazy,
    };
}

/**
 * The chunk ceilings GamePageTest asserts, read from the test itself so the
 * report never drifts from it. A ceiling the pattern cannot find is null.
 *
 * @param {string} [source]
 * @returns {{gameGzip: number|null, gameRaw: number|null, pageGzip: number|null, pageRaw: number|null, lazy: Record<string, {gzip: number, raw: number}>}}
 */
export function readCeilings(source = readFileSync(TEST_FILE, 'utf8')) {
    const find = (subject, kind) => {
        const pattern = new RegExp(`toBeLessThanOrEqual\\(([\\d_]+),\\s*"the ${subject} is \\{\\$${kind}\\} B ${kind}`);
        const match = pattern.exec(source);

        return match ? Number(match[1].replaceAll('_', '')) : null;
    };

    // The lazy chunks' table: 'manifest key' => [gzip, raw].
    const lazy = {};
    const table = /\$lazyCeilings = \[([\s\S]*?)\];/.exec(source);
    for (const [, key, gzip, raw] of table ? table[1].matchAll(/'([^']+)' => \[([\d_]+), ([\d_]+)\]/g) : []) {
        lazy[key] = { gzip: Number(gzip.replaceAll('_', '')), raw: Number(raw.replaceAll('_', '')) };
    }

    return {
        gameGzip: find('Game chunk', 'gzip'),
        gameRaw: find('Game chunk', 'raw'),
        pageGzip: find('/game page chunk', 'gzip'),
        pageRaw: find('/game page chunk', 'raw'),
        lazy,
    };
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Generated positions of a source map's segments as [line, column, source
 * index], -1 for a segment that maps to no source (bundler glue). Unlike
 * perf-capture's decodeMappings, which keeps mapped segments only, the
 * unmapped ones are kept: their text must not be billed to the module before.
 *
 * @param {string} mappings
 * @returns {number[][]}
 */
export function segmentStarts(mappings) {
    const starts = [];
    let sourceIndex = 0;
    mappings.split(';').forEach((lineText, line) => {
        let column = 0;
        for (const segmentText of lineText === '' ? [] : lineText.split(',')) {
            const values = [];
            let value = 0;
            let shift = 0;
            for (const char of segmentText) {
                const digit = BASE64.indexOf(char);
                value += (digit & 31) * 2 ** shift;
                if (digit & 32) {
                    shift += 5;
                } else {
                    values.push(value % 2 === 1 ? -Math.floor(value / 2) : Math.floor(value / 2));
                    value = 0;
                    shift = 0;
                }
            }
            column += values[0];
            if (values.length >= 4) {
                sourceIndex += values[1];
                starts.push([line, column, sourceIndex]);
            } else {
                starts.push([line, column, -1]);
            }
        }
    });

    return starts;
}

/**
 * Bytes of a chunk per source module, from its source map. Each segment owns
 * the generated text up to the next segment; text before the first segment
 * and the text of unmapped segments count as '(unmapped)'. Sizes are UTF-8
 * bytes: the chunk carries Cyrillic strings, so string length is not byte
 * length (map columns count UTF-16 units, as JavaScript string indices do).
 *
 * @param {string} code
 * @param {{sources: string[], mappings: string}} map
 * @param {string} mapDir directory the map's relative sources resolve against
 * @returns {Map<string, Buffer>}
 */
export function attributeBytes(code, map, mapDir) {
    const lineStarts = [0];
    for (let index = code.indexOf('\n'); index !== -1; index = code.indexOf('\n', index + 1)) {
        lineStarts.push(index + 1);
    }
    const marks = segmentStarts(map.mappings)
        .map(([line, column, source]) => [lineStarts[line] + column, source])
        .sort((a, b) => a[0] - b[0]);
    const names = map.sources.map((source) => moduleName(resolve(mapDir, source)));
    const parts = new Map();
    const add = (name, text) => {
        if (text.length === 0) {
            return;
        }
        if (!parts.has(name)) {
            parts.set(name, []);
        }
        parts.get(name).push(text);
    };
    add('(unmapped)', code.slice(0, marks.length > 0 ? marks[0][0] : code.length));
    for (let index = 0; index < marks.length; index++) {
        const end = index + 1 < marks.length ? marks[index + 1][0] : code.length;
        add(marks[index][1] === -1 ? '(unmapped)' : names[marks[index][1]] ?? '(unmapped)', code.slice(marks[index][0], end));
    }

    return new Map([...parts].map(([name, texts]) => [name, Buffer.from(texts.join(''), 'utf8')]));
}

/**
 * A readable module name: repo-relative for our sources, `three/…` and
 * `<package>/…` for node_modules.
 *
 * @param {string} absolute
 * @returns {string}
 */
function moduleName(absolute) {
    const path = absolute.replaceAll('\\', '/');
    const inModules = path.lastIndexOf('/node_modules/');
    if (inModules !== -1) {
        return path.slice(inModules + '/node_modules/'.length);
    }
    const rel = relative(ROOT, absolute).replaceAll('\\', '/');

    return rel.startsWith('resources/js/') ? rel.slice('resources/js/'.length) : rel;
}

/**
 * The Game chunk with its source map: the build's own map, or a scratch build
 * of the tree with hidden source maps.
 *
 * @param {string} buildDir
 * @param {string} gameFile
 * @returns {{code: string, map: object, mapDir: string, origin: string, cleanup: () => void}}
 */
function gameChunkWithMap(buildDir, gameFile) {
    const own = join(buildDir, `${gameFile}.map`);
    if (existsSync(own)) {
        return {
            code: readFileSync(join(buildDir, gameFile), 'utf8'),
            map: JSON.parse(readFileSync(own, 'utf8')),
            mapDir: join(buildDir, gameFile, '..'),
            origin: `the build's own source map (${relative(ROOT, own)})`,
            cleanup: () => {},
        };
    }
    const outDir = mkdtempSync(join(tmpdir(), 'padok-chunk-map-'));
    console.log(`No source map in ${buildDir}: building the tree with hidden source maps into ${outDir} …`);
    const run = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', outDir, '--emptyOutDir', '--sourcemap', 'hidden', '--logLevel', 'error'], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 26,
    });
    if (run.status !== 0) {
        rmSync(outDir, { recursive: true, force: true });
        throw new Error(`vite build with source maps failed (${run.status}):\n${(run.stderr || run.stdout).slice(-3000)}`);
    }
    const chunks = findGameChunks(outDir);

    return {
        code: readFileSync(join(outDir, chunks.game.file), 'utf8'),
        map: JSON.parse(readFileSync(join(outDir, `${chunks.game.file}.map`), 'utf8')),
        mapDir: join(outDir, chunks.game.file, '..'),
        origin: 'a scratch build of the tree with hidden source maps',
        cleanup: () => rmSync(outDir, { recursive: true, force: true }),
    };
}

const GAME_CHUNK_NAME = 'Game chunk';
const chunkName = (chunk) => (GAME_CHUNK_KEY.test(chunk.key) ? GAME_CHUNK_NAME : chunk.key);
const format = (value) => (value === null || value === undefined ? '—' : value.toLocaleString('en-US'));
const signed = (value) => (value > 0 ? `+${format(value)}` : format(value));

/**
 * `--selftest`: the report's own parts, without a build (well under a
 * second): every ceiling GamePageTest asserts is found, a hand-made source
 * map is attributed byte for byte (UTF-8, text before the first segment,
 * unmapped glue), PHP's gzip answers, and the manifest walk finds the Game
 * chunk as the test does.
 */
function selftest() {
    let checks = 0;
    const check = (name, test) => {
        try {
            test();
        } catch (error) {
            console.error(`FAIL: ${name}`);
            throw error;
        }
        checks++;
        console.log(`✓ ${name}`);
    };

    check('every chunk ceiling of GamePageTest is found, the lazy chunks\' table included', () => {
        const { lazy, ...ceilings } = readCeilings();
        for (const [name, value] of Object.entries(ceilings)) {
            assert.ok(Number.isInteger(value) && value > 0, `${name}: ${value} (the expectation message changed?)`);
        }
        assert.ok(ceilings.gameRaw > ceilings.gameGzip && ceilings.pageRaw > ceilings.pageGzip);
        const keys = ['sound', 'tvDirector', 'radioVoice', 'trackDressing', 'trackside', 'engineWorklet', 'clipRecorder', 'sightTags', 'roomDesktop', 'carFinish', 'carDriver', 'nightCarEnv', 'raceLife', 'fallingRain', 'natureSession', 'nature/wood', 'nature/broad', 'nature/palm', 'nature/dry', 'nature/sand', 'realPeople', 'skyClouds', 'realCity', 'realStands', 'realPits'].map((name) => `resources/js/game/${name}.js`);
        assert.deepEqual(Object.keys(lazy).sort(), [...keys].sort(), 'the $lazyCeilings table (step 7 W2, B8)');
        for (const [key, { gzip, raw }] of Object.entries(lazy)) {
            assert.ok(Number.isInteger(gzip) && gzip > 0 && raw > gzip, `${key}: ${gzip} / ${raw}`);
        }
    });

    check('a source map is attributed byte for byte: UTF-8, leading text and unmapped glue', () => {
        // Line 0 "Жab;c": `Ж` before the first segment, "ab" → a.js, ";c" and
        // the newline → b.js; line 1 "de": "d" → a.js, "e" is an unmapped segment.
        const parts = attributeBytes('Жab;c\nde', { sources: ['a.js', 'b.js'], mappings: 'CAAA,ECAA;ADAA,C' }, join(ROOT, 'resources', 'js', 'game'));
        assert.deepEqual(Object.fromEntries([...parts].map(([name, bytes]) => [name, bytes.toString('utf8')])), {
            '(unmapped)': 'Жe',
            'game/a.js': 'abd',
            'game/b.js': ';c\n',
        });
        assert.equal(parts.get('(unmapped)').length, 3, 'Ж is two UTF-8 bytes');
    });

    check('PHP gzencode-9 answers for several buffers in one call', () => {
        const [empty, repeated] = phpGzipSizes([Buffer.alloc(0), Buffer.from('a'.repeat(10_000))]);
        assert.equal(empty, 20, 'gzip of nothing is a 10 B header + 2 B block + 8 B trailer');
        assert.ok(repeated > 20 && repeated < 100, `10 000 × "a" → ${repeated} B`);
    });

    check('the manifest walk finds the page, its one Game chunk and that chunk\'s lazy chunks', () => {
        const dir = mkdtempSync(join(tmpdir(), 'padok-chunk-manifest-'));
        try {
            writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
                [PAGE_KEY]: { file: 'assets/Index-a.js', dynamicImports: ['_Game-b1.js', 'resources/js/Pages/Game/LapAnalysis.vue'] },
                '_Game-b1.js': { file: 'assets/Game-b1.js', dynamicImports: ['resources/js/game/carLinks.js'] },
                'resources/js/game/carLinks.js': { file: 'assets/carLinks-c.js' },
                'resources/js/Pages/Game/LapAnalysis.vue': { file: 'assets/LapAnalysis-d.js' },
            }));
            const chunks = findGameChunks(dir);
            assert.equal(chunks.page.file, 'assets/Index-a.js');
            assert.equal(chunks.game.file, 'assets/Game-b1.js');
            assert.deepEqual(chunks.lazy, [{ key: 'resources/js/game/carLinks.js', file: 'assets/carLinks-c.js' }]);
            assert.equal(chunkName(chunks.game), GAME_CHUNK_NAME, 'a saved report keys the Game chunk by role, not by hash');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    console.log(`СЕЛФТЕСТ ОК: chunk size report, ${checks} checks.`);
}

function main() {
    const options = parseArgs(process.argv.slice(2), {
        build: process.env.GAME_BUILD_DIR ?? join(ROOT, 'public', 'build'),
        modules: false,
        top: 40,
        save: '',
        compare: '',
        selftest: false,
    });
    if (options.selftest) {
        selftest();

        return;
    }
    const buildDir = resolve(options.build);
    const chunks = findGameChunks(buildDir);
    const ceilings = readCeilings();

    const files = [chunks.game, chunks.page, ...chunks.lazy];
    const buffers = files.map(({ file }) => readFileSync(join(buildDir, file)));
    const gzip = phpGzipSizes(buffers);
    const sized = files.map((chunk, index) => ({ ...chunk, raw: buffers[index].length, gzip: gzip[index] }));
    const [game, page, ...lazy] = sized;

    console.log(`Build: ${buildDir}`);
    console.log('Sizes: raw bytes and PHP gzencode(…, 9), as GamePageTest measures them.\n');
    const row = (label, chunk, gzipCeiling, rawCeiling) => {
        const headroom = gzipCeiling === null ? '' : `  gzip headroom ${signed(gzipCeiling - chunk.gzip)}`;
        const rawHeadroom = rawCeiling === null ? '' : `  raw headroom ${signed(rawCeiling - chunk.raw)}`;
        console.log(`${label.padEnd(16)} ${format(chunk.raw).padStart(10)} raw ${format(chunk.gzip).padStart(9)} gzip  (ceilings ${format(gzipCeiling)} gzip / ${format(rawCeiling)} raw)${headroom}${rawHeadroom}`);
        console.log(`${''.padEnd(16)} ${chunk.file}`);
    };
    row('Game chunk', game, ceilings.gameGzip, ceilings.gameRaw);
    row('/game page', page, ceilings.pageGzip, ceilings.pageRaw);
    if (lazy.length > 0) {
        console.log('\nLazy chunks the Game chunk loads:');
        for (const chunk of [...lazy].sort((a, b) => b.gzip - a.gzip)) {
            const ceiling = ceilings.lazy[chunk.key];
            const headroom = ceiling ? `  (ceilings ${format(ceiling.gzip)} / ${format(ceiling.raw)}: headroom ${signed(ceiling.gzip - chunk.gzip)} gzip, ${signed(ceiling.raw - chunk.raw)} raw)` : '';
            console.log(`  ${format(chunk.raw).padStart(9)} raw ${format(chunk.gzip).padStart(8)} gzip  ${chunk.key}${headroom}`);
        }
    }

    const report = {
        build: buildDir,
        measuredAt: new Date().toISOString(),
        compressor: 'php gzencode level 9',
        // The Game chunk's manifest key carries its hash; a saved report keys it by role.
        chunks: Object.fromEntries(sized.map((chunk) => [chunkName(chunk), { file: chunk.file, raw: chunk.raw, gzip: chunk.gzip }])),
        modules: null,
    };

    if (options.modules) {
        const source = gameChunkWithMap(buildDir, chunks.game.file);
        try {
            const attributedRaw = Buffer.byteLength(source.code, 'utf8');
            const same = attributedRaw === game.raw && source.code === readFileSync(join(buildDir, game.file), 'utf8');
            console.log(`\nGame chunk by source module, from ${source.origin}:`);
            if (!same) {
                console.log(`  NOTE: the attributed chunk (${format(attributedRaw)} B raw) is not the measured one (${format(game.raw)} B): the tree changed since that build.`);
            }
            const parts = attributeBytes(source.code, source.map, source.mapDir);
            const names = [...parts.keys()];
            const moduleGzip = phpGzipSizes(names.map((name) => parts.get(name)));
            const modules = names
                .map((name, index) => ({ source: name, raw: parts.get(name).length, gzip: moduleGzip[index] }))
                .sort((a, b) => b.gzip - a.gzip);
            const rawSum = modules.reduce((sum, module) => sum + module.raw, 0);
            const gzipSum = modules.reduce((sum, module) => sum + module.gzip, 0);
            console.log(`  ${modules.length} modules, ${format(rawSum)} B raw; gzip-9 per module on its own, summed: ${format(gzipSum)} B (the chunk compresses to fewer: modules share a dictionary)`);
            for (const module of modules.slice(0, options.top)) {
                console.log(`  ${format(module.raw).padStart(9)} raw ${format(module.gzip).padStart(8)} gzip  ${module.source}`);
            }
            if (modules.length > options.top) {
                console.log(`  … ${modules.length - options.top} more (--top=${modules.length} lists all)`);
            }
            report.modules = modules;
            report.modulesIdentical = same;
        } finally {
            source.cleanup();
        }
    }

    if (options.compare) {
        const before = JSON.parse(readFileSync(resolve(options.compare), 'utf8'));
        console.log(`\nChange against ${options.compare} (${before.measuredAt ?? 'undated'}):`);
        for (const chunk of sized) {
            const old = before.chunks?.[chunkName(chunk)];
            if (old) {
                console.log(`  ${signed(chunk.raw - old.raw).padStart(9)} raw ${signed(chunk.gzip - old.gzip).padStart(8)} gzip  ${chunkName(chunk)}`);
            } else {
                console.log(`  ${'new'.padStart(9)}     ${''.padStart(8)}       ${chunkName(chunk)}`);
            }
        }
        if (report.modules && before.modules) {
            const old = new Map(before.modules.map((module) => [module.source, module]));
            const now = new Map(report.modules.map((module) => [module.source, module]));
            const changes = [...new Set([...old.keys(), ...now.keys()])]
                .map((name) => {
                    const a = old.get(name) ?? { raw: 0, gzip: 0 };
                    const b = now.get(name) ?? { raw: 0, gzip: 0 };

                    return { source: name, raw: b.raw - a.raw, gzip: b.gzip - a.gzip, added: !old.has(name), removed: !now.has(name) };
                })
                .filter((change) => change.raw !== 0 || change.gzip !== 0)
                .sort((a, b) => Math.abs(b.gzip) - Math.abs(a.gzip) || Math.abs(b.raw) - Math.abs(a.raw));
            console.log(`  by module (${changes.length} changed):`);
            for (const change of changes.slice(0, options.top)) {
                const note = change.added ? '  (new)' : change.removed ? '  (gone)' : '';
                console.log(`  ${signed(change.raw).padStart(9)} raw ${signed(change.gzip).padStart(8)} gzip  ${change.source}${note}`);
            }
        }
    }

    if (options.save) {
        writeFileSync(resolve(options.save), `${JSON.stringify(report, null, 2)}\n`);
        console.log(`\nSaved: ${resolve(options.save)}`);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        main();
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
