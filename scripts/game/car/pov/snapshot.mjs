// POV harness game-module snapshot. Other workflows edit resources/js/game while the car is built, so the harness
// reads a frozen copy (server.mjs resolves it by default). A snapshot is taken ONCE and never edited: take a new one.
//
//   node snapshot.mjs --out <work>/pov-snapshot [--src <dir>]      copy --src/* to <out>/game + write <out>/manifest.json
//   node snapshot.mjs --out <work>/pov-snapshot --manifest-only    manifest for an existing <out>/game (a copy taken by
//                     [--note <text>]                             hand); records which files differ from --src now
//   node snapshot.mjs --out <work>/pov-snapshot --verify           exit 1 unless <out>/game still matches the manifest
//
// --src defaults to the repo's resources/js/game working tree. The manifest holds every file's sha256 and size, the
// run.mjs digest (sha256 of JSON.stringify({file: sha256}) over the *.js, sorted: comparable with metrics.json of any
// POV run since W0-D), git HEAD with the files that differ from it, and the harness's import closure (the modules it
// actually loads: harness.js imports + cockpitShell.js for the padok shim, followed through their static imports).
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIVE_GAME_DIR, REPO, jsDigest, sha256File, verifyGameRoot } from './server.mjs';

// harness.js imports these through /game or /game-padok; server.mjs reads cockpitShell.js for the padok shim
export const HARNESS_ENTRIES = ['camera.js', 'cockpit.js', 'cockpitWheel.js', 'cockpitFraming.js', 'track.js', 'car.js',
    'cockpitLighting.js', 'cockpitShell.js'];

const IMPORT_RE = /(?:import|export)\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

export function importClosure(root, entries = HARNESS_ENTRIES) {
    const seen = new Set();
    const external = new Set();
    const outside = new Set();
    const missing = new Set();
    const walk = (rel) => {
        if (seen.has(rel) || missing.has(rel)) return;
        if (!existsSync(join(root, rel))) {
            missing.add(rel);  // the harness would 404 on it: the snapshot is incomplete
            return;
        }
        seen.add(rel);
        const src = readFileSync(join(root, rel), 'utf8');
        for (const m of src.matchAll(IMPORT_RE)) {
            const spec = m[1] ?? m[2];
            if (!spec.startsWith('.')) {
                external.add(spec);
                continue;
            }
            const target = normalize(join(dirname(rel), spec)).split(sep).join('/');
            if (target.startsWith('..')) outside.add(`${rel} -> ${spec}`);
            else walk(target);
        }
    };
    entries.forEach(walk);
    return { entries, modules: [...seen].sort(), missing: [...missing].sort(), external: [...external].sort(),
        outsideRoot: [...outside].sort() };
}

function gitDiffers(src) {
    const rel = relative(REPO, src).split(sep).join('/');
    if (rel.startsWith('..')) return { head: null, note: 'source outside the repository' };
    try {
        const head = execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
        const lines = execFileSync('git', ['-C', REPO, 'status', '--porcelain', '--', rel], { encoding: 'utf8' }).split('\n').filter(Boolean);
        return { head, source: rel, differFromHead: lines.map((l) => ({ status: l.slice(0, 2).trim(), file: l.slice(3).split('/').pop() })) };
    } catch (error) {
        return { head: null, note: String(error).slice(0, 200) };
    }
}

export function writeManifest(out, src, { copied, note = null }) {
    const root = join(out, 'game');
    const files = Object.fromEntries(readdirSync(root).filter((f) => statSync(join(root, f)).isFile()).sort()
        .map((f) => [f, { sha256: sha256File(join(root, f)), bytes: statSync(join(root, f)).size }]));
    const liveNow = existsSync(src) ? Object.keys(files).filter((f) => !existsSync(join(src, f)) || sha256File(join(src, f)) !== files[f].sha256) : null;
    const manifest = {
        created_utc: new Date().toISOString(), how: copied ? 'copied by snapshot.mjs' : 'existing copy, manifest by snapshot.mjs --manifest-only',
        note,
        source: src, git: gitDiffers(src), js_digest: jsDigest(root).digest,
        source_differs_now: liveNow, harness_closure: importClosure(root), files,
    };
    writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`);
    return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const argv = process.argv;
    const arg = (name) => {
        const i = argv.indexOf(`--${name}`);
        return i > 0 ? argv[i + 1] : undefined;
    };
    if (!arg('out')) throw new Error('--out <work>/pov-snapshot is required');
    const out = resolve(arg('out'));
    const src = resolve(arg('src') ?? LIVE_GAME_DIR);
    const root = join(out, 'game');
    if (argv.includes('--verify')) {
        const check = verifyGameRoot({ root, manifest: join(out, 'manifest.json') });
        console.log(JSON.stringify(check, null, 1));
        process.exit(check.verified ? 0 : 1);
    }
    if (existsSync(join(out, 'manifest.json'))) throw new Error(`${out} already has a manifest: a snapshot is never rewritten, use a new --out`);
    let copied = false;
    if (!argv.includes('--manifest-only')) {
        if (existsSync(root) && readdirSync(root).length) throw new Error(`${root} is not empty (use --manifest-only for a copy taken by hand)`);
        mkdirSync(root, { recursive: true });
        for (const f of readdirSync(src)) {
            if (statSync(join(src, f)).isFile()) copyFileSync(join(src, f), join(root, f));
        }
        copied = true;
    }
    const m = writeManifest(out, src, { copied, note: arg('note') ?? null });
    const c = m.harness_closure;
    console.log(`SNAPSHOT ${root}: ${Object.keys(m.files).length} files, js digest ${m.js_digest}; harness closure ${c.modules.length} `
        + `modules (missing ${c.missing.length}; external ${c.external.join(', ')}; outside root ${c.outsideRoot.length}); differ from source now: `
        + `${m.source_differs_now?.length ?? 'n/a'}; differ from git HEAD: ${m.git.differFromHead?.length ?? 'n/a'}`);
}
