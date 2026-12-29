#!/usr/bin/env node
/**
 * Writes `.gz` (gzip -9) and `.br` (brotli q11) copies next to the static files
 * nginx serves, for `gzip_static` / `brotli_static` in
 * docs/nginx-padok-assets.conf. deploy.sh runs it three times: `--prune` on
 * the game asset folders right after `git pull`, then a full run on the new
 * client build (public/build-next) and on the game folders before the swap.
 *
 *   node scripts/precompress.mjs [--no-brotli] <dir>...          compress what is missing or stale, prune orphans
 *   node scripts/precompress.mjs --prune [--no-brotli] <dir>...  only delete stale copies, orphans and temp files
 *   node scripts/precompress.mjs --check [--no-brotli] <dir>...  change nothing; exit 1 when a copy is stale or orphaned
 *   node scripts/precompress.mjs --selftest                      round trip in a temp folder
 *
 * `--no-brotli` writes no `.br` and deletes the `.br` copies it finds. deploy.sh
 * passes it while the live nginx config has no `brotli_static on`: the copies
 * would cost CPU and disk for nothing, and one left behind could be served
 * the day brotli is switched on.
 *
 * Rules:
 * - Only formats that compress (COMPRESSIBLE). JPEG, PNG, WebP, MP3 and WOFF2
 *   are already compressed and never get a copy.
 * - Files under MIN_BYTES get no copy: nginx sends them as they are or
 *   compresses them on the fly (gzip_min_length is the same 1024).
 * - A copy is kept only when it saves at least MIN_SAVING of the original, so
 *   nginx never sends an encoded body that costs more than it saves.
 * - A copy carries its source's mtime. A copy with any other mtime is stale:
 *   `git pull` gives a changed file a new mtime, and deploy.sh's carry-over of
 *   the previous release uses `cp -p`, which keeps a source and its copies in
 *   step. Stale copies are deleted before anything is compressed, so a killed
 *   run can leave a missing copy (nginx falls back to the original) but never
 *   an outdated one. nginx does not compare mtimes: between the moment git
 *   writes a new file and the moment its stale copy is deleted, gzip clients
 *   get the old bytes. deploy.sh's `--prune` right after `git pull` keeps that
 *   window to seconds instead of the length of the frontend build.
 * - Writes go to a temp file that is renamed into place: nginx keeps serving
 *   the live game folders while this runs.
 * - Orphans (a copy whose source is gone or fell under the floor) and temp
 *   files of an interrupted run are removed. Only copies this script could have
 *   written count: `x.tar.gz` is left alone, `x.json.gz` is ours.
 * - Symlinks are neither followed nor compressed.
 * - `--check` fails only on what could make nginx send wrong bytes (a stale
 *   copy or an orphan). A missing copy is reported but harmless: nginx sends
 *   the original, and an incompressible file never gets one.
 */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const brotliCompress = promisify(zlib.brotliCompress);
const brotliDecompress = promisify(zlib.brotliDecompress);

/** Extensions worth a compressed copy; true = text (brotli's text mode). */
const COMPRESSIBLE = new Map([
    ['.js', true],
    ['.mjs', true],
    ['.css', true],
    ['.json', true],
    ['.webmanifest', true],
    ['.svg', true],
    ['.txt', true],
    ['.xml', true],
    ['.hdr', false],
    ['.glb', false],
    ['.bin', false],
    ['.wasm', false],
]);

const MIN_BYTES = 1024;
const MIN_SAVING = 0.05;

const GZIP = {
    suffix: '.gz',
    // memLevel stays at zlib's 8: 9 came out larger on the Game chunk and the car.
    compress: (buffer) => gzip(buffer, { level: zlib.constants.Z_BEST_COMPRESSION }),
    decompress: gunzip,
};

const ENCODINGS = [
    GZIP,
    {
        suffix: '.br',
        compress: (buffer, isText) => brotliCompress(buffer, {
            params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
                [zlib.constants.BROTLI_PARAM_LGWIN]: zlib.constants.BROTLI_MAX_WINDOW_BITS,
                [zlib.constants.BROTLI_PARAM_MODE]: isText
                    ? zlib.constants.BROTLI_MODE_TEXT
                    : zlib.constants.BROTLI_MODE_GENERIC,
                [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buffer.length,
            },
        }),
        decompress: brotliDecompress,
    },
];

const COPY_SUFFIX = /\.(gz|br)$/;
const TEMP_FILE = /\.(gz|br)\.tmp-\d+-\d+$/;

let tempCounter = 0;

/**
 * Every regular file below `dir` (symlinks skipped), as absolute paths.
 *
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function listFiles(dir) {
    const files = [];
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.isSymbolicLink()) {
            continue;
        }
        if (entry.isDirectory()) {
            files.push(...await listFiles(path));
        } else if (entry.isFile()) {
            files.push(path);
        }
    }

    return files;
}

/**
 * Same mtime within a millisecond. utimes takes float seconds, so a copy lands
 * within float error of its source; a real change (git pull, an edit) moves the
 * mtime by far more.
 */
const sameMtime = (a, b) => Math.abs(a.mtimeMs - b.mtimeMs) < 1;

/**
 * @param {string} path
 * @returns {Promise<import('node:fs').Stats|null>}
 */
async function statOrNull(path) {
    try {
        return await fs.lstat(path);
    } catch (error) {
        if (error.code === 'ENOENT') {
            return null;
        }
        throw error;
    }
}

/**
 * @typedef {object} Plan
 * @property {string[]} stale  copies out of step with their source
 * @property {string[]} orphans  copies whose source is gone or under the floor
 * @property {string[]} unwanted  fresh copies of an encoding this run does not write (`.br` under --no-brotli)
 * @property {string[]} temps  temp files of an interrupted run
 * @property {{source: string, stat: import('node:fs').Stats, isText: boolean, encodings: typeof ENCODINGS}[]} jobs
 * @property {number} fresh  copies already in step with their source
 * @property {number} sources  files that qualify for copies
 */

/** The source a copy belongs to, or null when the file is not a copy this script writes. */
function sourceOfCopy(file) {
    if (!COPY_SUFFIX.test(file)) {
        return null;
    }
    const source = file.replace(COPY_SUFFIX, '');

    return COMPRESSIBLE.has(extname(source).toLowerCase()) ? source : null;
}

/**
 * Works out what a run would do in `dirs`, touching nothing. Staleness is
 * judged for every encoding, wanted or not: a stale `.br` is wrong bytes the
 * moment brotli is switched on.
 *
 * @param {string[]} dirs
 * @param {typeof ENCODINGS} wanted  the encodings this run writes
 * @returns {Promise<Plan>}
 */
async function plan(dirs, wanted) {
    /** @type {Plan} */
    const result = { stale: [], orphans: [], unwanted: [], temps: [], jobs: [], fresh: 0, sources: 0 };

    for (const dir of dirs) {
        const files = await listFiles(dir);
        const present = new Set(files);
        const qualifying = new Map();

        for (const file of files) {
            if (TEMP_FILE.test(file)) {
                result.temps.push(file);
                continue;
            }
            if (sourceOfCopy(file) !== null) {
                continue;
            }
            const isText = COMPRESSIBLE.get(extname(file).toLowerCase());
            if (isText === undefined) {
                continue;
            }
            const stat = await fs.lstat(file);
            if (stat.size < MIN_BYTES) {
                continue;
            }
            qualifying.set(file, { stat, isText });
        }

        for (const file of files) {
            const source = sourceOfCopy(file);
            if (source !== null && !qualifying.has(source)) {
                result.orphans.push(file);
            }
        }

        for (const [source, { stat, isText }] of qualifying) {
            result.sources += 1;
            const missing = [];
            for (const encoding of ENCODINGS) {
                const copyPath = source + encoding.suffix;
                const copy = present.has(copyPath) ? await fs.lstat(copyPath) : null;
                const isWanted = wanted.includes(encoding);
                if (copy !== null && copy.size > 0 && sameMtime(copy, stat)) {
                    if (isWanted) {
                        result.fresh += 1;
                    } else {
                        result.unwanted.push(copyPath);
                    }
                    continue;
                }
                if (copy !== null) {
                    result.stale.push(copyPath);
                }
                if (isWanted) {
                    missing.push(encoding);
                }
            }
            if (missing.length > 0) {
                result.jobs.push({ source, stat, isText, encodings: missing });
            }
        }
    }

    return result;
}

/**
 * Writes `buffer` to `path` through a temp file, with the source's mode and mtime.
 *
 * @param {string} path
 * @param {Buffer} buffer
 * @param {import('node:fs').Stats} sourceStat
 */
async function writeCopy(path, buffer, sourceStat) {
    tempCounter += 1;
    const temp = `${path}.tmp-${process.pid}-${tempCounter}`;
    try {
        await fs.writeFile(temp, buffer, { mode: sourceStat.mode & 0o777 });
        await fs.chmod(temp, sourceStat.mode & 0o777);
        // Numbers, not the Stats Dates: those are rounded to whole milliseconds.
        await fs.utimes(temp, sourceStat.atimeMs / 1000, sourceStat.mtimeMs / 1000);
        await fs.rename(temp, path);
    } catch (error) {
        await fs.rm(temp, { force: true });
        throw error;
    }
}

/**
 * Runs `worker` over `items` with at most `limit` in flight.
 *
 * @template T
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T) => Promise<void>} worker
 */
async function pool(items, limit, worker) {
    let next = 0;
    const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const item = items[next];
            next += 1;
            await worker(item);
        }
    });
    await Promise.all(lanes);
}

/**
 * The encodings a run writes: brotli only when nginx serves it.
 *
 * @param {boolean} brotli
 * @returns {typeof ENCODINGS}
 */
const encodingsFor = (brotli) => (brotli ? ENCODINGS : [GZIP]);

/**
 * Brings the copies in `dirs` in step with their sources. With `prune` it only
 * deletes what could be wrong (stale copies, orphans, unwanted `.br`, temp
 * files) and writes nothing: fast enough to run right after `git pull`.
 *
 * @param {string[]} dirs
 * @param {{log?: (line: string) => void, concurrency?: number, brotli?: boolean, prune?: boolean}} [options]
 * @returns {Promise<{written: number, removed: number, skipped: number, failed: string[], sources: number, fresh: number, bytes: {raw: number, gz: number, br: number}}>}
 */
export async function precompress(dirs, options = {}) {
    const log = options.log ?? (() => {});
    // zlib's async work runs on the libuv pool (4 threads by default); leave a
    // core to php-fpm and nginx, which keep serving while a deploy runs.
    const concurrency = options.concurrency ?? Math.max(1, Math.min(4, availableParallelism() - 1));
    const prune = options.prune ?? false;
    const work = await plan(dirs, encodingsFor(options.brotli ?? true));
    const summary = {
        written: 0,
        removed: 0,
        skipped: 0,
        failed: [],
        sources: work.sources,
        fresh: work.fresh,
        bytes: { raw: 0, gz: 0, br: 0 },
    };

    // Stale copies go first, before the slow part: from here on nginx sends
    // either a fresh copy or the original, never yesterday's bytes.
    for (const path of [...work.stale, ...work.orphans, ...work.unwanted, ...work.temps]) {
        await fs.rm(path, { force: true });
        summary.removed += 1;
    }

    if (prune) {
        log(
            `precompress --prune: ${summary.removed} removed (${work.stale.length} stale, `
            + `${work.orphans.length} orphaned, ${work.unwanted.length} unwanted, ${work.temps.length} temp files), `
            + `${work.jobs.reduce((sum, job) => sum + job.encodings.length, 0)} copies left for the full run`,
        );

        return summary;
    }

    await pool(work.jobs, concurrency, async (job) => {
        try {
            const buffer = await fs.readFile(job.source);
            // The file changed while it was planned: next run picks it up.
            const now = await fs.lstat(job.source);
            if (!sameMtime(now, job.stat) || now.size !== buffer.length) {
                summary.skipped += 1;
                return;
            }
            for (const encoding of job.encodings) {
                const encoded = await encoding.compress(buffer, job.isText);
                const copyPath = job.source + encoding.suffix;
                if (encoded.length > buffer.length * (1 - MIN_SAVING)) {
                    await fs.rm(copyPath, { force: true });
                    summary.skipped += 1;
                    continue;
                }
                await writeCopy(copyPath, encoded, job.stat);
                summary.written += 1;
                summary.bytes[encoding.suffix.slice(1)] += encoded.length;
            }
            summary.bytes.raw += buffer.length;
        } catch (error) {
            // Never leave an outdated copy behind a failure: without one nginx
            // sends the original, which is always correct.
            for (const encoding of ENCODINGS) {
                await fs.rm(job.source + encoding.suffix, { force: true }).catch(() => {});
            }
            summary.failed.push(`${job.source}: ${error.message}`);
        }
    });

    log(
        `precompress: ${summary.sources} files qualify, ${summary.fresh} copies already fresh, `
        + `${summary.written} written, ${summary.removed} removed, ${summary.skipped} not worth it`
        + (summary.bytes.raw > 0
            ? ` (new: ${summary.bytes.raw} B -> gz ${summary.bytes.gz} B, br ${summary.bytes.br} B)`
            : ''),
    );
    for (const failure of summary.failed) {
        log(`precompress FAILED ${failure}`);
    }

    return summary;
}

/**
 * Reports what a run would change, touching nothing.
 *
 * @param {string[]} dirs
 * @param {{brotli?: boolean}} [options]
 * @returns {Promise<{missing: number, stale: string[], orphans: string[], unwanted: string[], temps: string[], sources: number, fresh: number}>}
 */
export async function check(dirs, options = {}) {
    const work = await plan(dirs, encodingsFor(options.brotli ?? true));

    return {
        missing: work.jobs.reduce((sum, job) => sum + job.encodings.length, 0),
        stale: work.stale,
        orphans: work.orphans,
        unwanted: work.unwanted,
        temps: work.temps,
        sources: work.sources,
        fresh: work.fresh,
    };
}

async function selftest() {
    const root = await fs.mkdtemp(join(tmpdir(), 'padok-precompress-'));
    const assets = join(root, 'assets');
    let checks = 0;
    const ok = (name, condition) => {
        assert.ok(condition, name);
        checks += 1;
    };
    const exists = async (path) => (await statOrNull(path)) !== null;

    try {
        const text = Array.from({ length: 4000 }, (_, i) => `export const value${i % 97} = "padok-${i % 13}";\n`).join('');
        await fs.mkdir(join(assets, 'deep'), { recursive: true });
        await fs.writeFile(join(assets, 'app.js'), text);
        await fs.writeFile(join(assets, 'deep', 'style.css'), text.replaceAll('export const', '.rule'));
        await fs.writeFile(join(assets, 'tiny.js'), 'export {};\n');
        await fs.writeFile(join(assets, 'photo.jpg'), randomBytes(8192));
        await fs.writeFile(join(assets, 'noise.glb'), randomBytes(8192));
        await fs.writeFile(join(assets, 'gone.js.gz'), 'orphan');
        await fs.writeFile(join(assets, 'tiny.js.gz'), 'orphan of a file under the floor');
        await fs.writeFile(join(assets, 'archive.tar.gz'), 'not a copy this script writes');
        await fs.writeFile(join(assets, 'app.js.gz.tmp-123-4'), 'leftover of a killed run');
        let linked = false;
        try {
            await fs.symlink(join(assets, 'app.js'), join(assets, 'link.js'));
            linked = true;
        } catch {
            // Windows without the symlink privilege: Linux covers the rule.
        }

        const before = await check([root]);
        ok('check counts six missing copies (two of them incompressible)', before.missing === 6);
        ok('check sees the two orphans', before.orphans.length === 2);
        ok('check sees the temp file', before.temps.length === 1);
        ok('check sees nothing stale yet', before.stale.length === 0);

        const first = await precompress([root], { concurrency: 2 });
        ok('first run writes gz and br for the two qualifying files', first.written === 4);
        ok('first run removes the two orphans and the temp file', first.removed === 3);
        ok('noise compresses by less than the floor: no copy', first.skipped === 2);
        ok('no failures', first.failed.length === 0);

        const source = await fs.readFile(join(assets, 'app.js'));
        const sourceStat = await fs.stat(join(assets, 'app.js'));
        for (const encoding of ENCODINGS) {
            const copyPath = join(assets, `app.js${encoding.suffix}`);
            const copy = await fs.readFile(copyPath);
            ok(`${encoding.suffix} decodes to the source byte for byte`, (await encoding.decompress(copy)).equals(source));
            ok(`${encoding.suffix} is much smaller than the source`, copy.length < source.length / 4);
            ok(`${encoding.suffix} carries the source mtime`, sameMtime(await fs.stat(copyPath), sourceStat));
        }
        ok('nested folders are walked', await exists(join(assets, 'deep', 'style.css.br')));
        ok('files under the floor get no copy', !await exists(join(assets, 'tiny.js.gz')));
        ok('jpg gets no copy', !await exists(join(assets, 'photo.jpg.gz')));
        ok('incompressible glb gets no copy', !await exists(join(assets, 'noise.glb.gz')));
        ok('the orphan is gone', !await exists(join(assets, 'gone.js.gz')));
        ok('a .gz this script never writes is left alone', await exists(join(assets, 'archive.tar.gz')));
        ok('the temp file is gone', !await exists(join(assets, 'app.js.gz.tmp-123-4')));
        if (linked) {
            ok('symlinks get no copy', !await exists(join(assets, 'link.js.gz')));
        }

        const second = await precompress([root]);
        ok('second run rewrites and removes nothing', second.written === 0 && second.removed === 0);
        ok('second run counts four fresh copies', second.fresh === 4);
        const clean = await check([root]);
        ok('after a run nothing is stale or orphaned', clean.stale.length === 0 && clean.orphans.length === 0);
        ok('only the incompressible file stays without copies', clean.missing === 2);

        // A changed source, as after git pull: new bytes and a new mtime.
        const changed = `${text}export const late = 1;\n`;
        await fs.writeFile(join(assets, 'app.js'), changed);
        const later = new Date(sourceStat.mtimeMs + 5000);
        await fs.utimes(join(assets, 'app.js'), later, later);
        ok('check flags both stale copies', (await check([root])).stale.length === 2);
        const third = await precompress([root]);
        ok('third run rewrites the stale pair only', third.written === 2);
        ok(
            'the rewritten copy holds the new bytes',
            (await gunzip(await fs.readFile(join(assets, 'app.js.gz')))).toString() === changed,
        );

        // An older source (a rollback checkout) invalidates the copies too.
        const older = new Date(sourceStat.mtimeMs - 60000);
        await fs.utimes(join(assets, 'app.js'), older, older);
        ok('an older source also invalidates the copies', (await check([root])).stale.length === 2);
        await precompress([root]);

        // cp -p (deploy.sh's carry-over) keeps a copy fresh in its new folder.
        await fs.mkdir(join(root, 'next', 'assets'), { recursive: true });
        for (const name of ['app.js', 'app.js.gz', 'app.js.br']) {
            const from = join(assets, name);
            const to = join(root, 'next', 'assets', name);
            await fs.copyFile(from, to);
            const stat = await fs.stat(from);
            await fs.utimes(to, stat.atimeMs / 1000, stat.mtimeMs / 1000);
        }
        const carried = await precompress([join(root, 'next')]);
        ok('carried copies stay fresh', carried.written === 0 && carried.fresh === 2);

        // --no-brotli (deploy.sh while nginx has no brotli_static): no .br is
        // written and the ones already there go, so none can surface the day
        // brotli is switched on. The fresh .gz copies stay as they are.
        const gzBefore = await fs.stat(join(assets, 'app.js.gz'));
        ok('check --no-brotli lists the fresh .br copies as unwanted', (await check([assets], { brotli: false })).unwanted.length === 2);
        const gzOnly = await precompress([assets], { brotli: false });
        ok('--no-brotli removes the two .br copies and writes nothing', gzOnly.removed === 2 && gzOnly.written === 0);
        ok(
            '--no-brotli leaves no .br behind',
            !await exists(join(assets, 'app.js.br')) && !await exists(join(assets, 'deep', 'style.css.br')),
        );
        ok('--no-brotli keeps the fresh .gz copies', gzOnly.fresh === 2 && sameMtime(await fs.stat(join(assets, 'app.js.gz')), gzBefore));
        const gzClean = await check([assets], { brotli: false });
        ok('under --no-brotli only the incompressible file lacks a copy', gzClean.missing === 1 && gzClean.unwanted.length === 0);
        ok('a full run brings the .br copies back', (await precompress([assets])).written === 2);

        // --prune (deploy.sh right after git pull): a changed source loses its
        // copies at once, an orphan goes, and nothing is compressed.
        await fs.writeFile(join(assets, 'app.js'), `${changed}export const pulled = 2;\n`);
        const pulledAt = new Date(sourceStat.mtimeMs + 120000);
        await fs.utimes(join(assets, 'app.js'), pulledAt, pulledAt);
        await fs.writeFile(join(assets, 'removed.json.gz'), 'copy of a file git deleted');
        ok('a stale .br counts as stale under --no-brotli too', (await check([assets], { brotli: false })).stale.length === 2);
        const pruned = await precompress([assets], { prune: true });
        ok('--prune removes the stale pair and the orphan', pruned.removed === 3);
        ok('--prune writes nothing', pruned.written === 0 && !await exists(join(assets, 'app.js.gz')));
        ok('--prune leaves fresh copies of other files alone', await exists(join(assets, 'deep', 'style.css.gz')));
        const afterPrune = await check([assets]);
        ok(
            'after --prune nothing is stale or orphaned; the full run has four copies to try',
            afterPrune.stale.length === 0 && afterPrune.orphans.length === 0 && afterPrune.missing === 4,
        );
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }

    console.log(`precompress selftest: ${checks} checks passed`);
}

async function main(argv) {
    if (argv.includes('--selftest')) {
        await selftest();

        return 0;
    }

    const flags = ['--check', '--prune', '--no-brotli'];
    const checkOnly = argv.includes('--check');
    const prune = argv.includes('--prune');
    const brotli = !argv.includes('--no-brotli');
    const dirs = argv.filter((arg) => !arg.startsWith('--')).map((dir) => resolve(dir));
    const unknown = argv.filter((arg) => arg.startsWith('--') && !flags.includes(arg));
    if (dirs.length === 0 || unknown.length > 0 || (checkOnly && prune)) {
        console.error('usage: node scripts/precompress.mjs [--check | --prune] [--no-brotli] <dir>... | --selftest');

        return 2;
    }
    for (const dir of dirs) {
        const stat = await statOrNull(dir);
        if (stat === null || !stat.isDirectory()) {
            console.error(`precompress: not a folder: ${dir}`);

            return 2;
        }
    }

    if (checkOnly) {
        const report = await check(dirs, { brotli });
        console.log(
            `precompress --check: ${report.sources} files qualify, ${report.fresh} copies fresh, `
            + `${report.missing} to write, ${report.stale.length} stale, ${report.orphans.length} orphaned, `
            + `${report.unwanted.length} unwanted, ${report.temps.length} temp files`,
        );
        for (const path of [...report.stale, ...report.orphans]) {
            console.log(`  wrong bytes possible: ${path}`);
        }

        return report.stale.length === 0 && report.orphans.length === 0 ? 0 : 1;
    }

    const summary = await precompress(dirs, { log: (line) => console.log(line), brotli, prune });

    return summary.failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = await main(process.argv.slice(2));
}
