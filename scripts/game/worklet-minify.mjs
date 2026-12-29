/**
 * Build-time minification of the engine's AudioWorklet module (step 7, W2.3).
 *
 * Game.js imports engineWorklet.js with `?url`, and Vite emits a `?url` asset
 * byte for byte as it is on disk: about 56 KB with every comment (15 KB gzip),
 * fetched at the first „Карай“ before the physical engine can play (the
 * oscillator voice stands in until then). This plugin takes over the build's
 * load of exactly that import, minifies the module the way Vite minifies the
 * game's chunks (esbuild through Vite's transformWithEsbuild, the build's
 * target, UTF-8 output) and emits it as the same asset:
 * - the manifest still names it under resources/js/game/engineWorklet.js, the
 *   key GameLobbyAssets reads for the lobby warm-up;
 * - the chunk that imports it still holds its URL as a plain string (Vite's
 *   asset placeholder, resolved in renderChunk), which GameLobbyAssetsTest
 *   looks for;
 * - the hash in the file name is the hash of the minified bytes that ship.
 *
 * What does not change: it stays an ES module with the same exports, and it
 * registers 'padok-engine' when it runs in an AudioWorkletGlobalScope. Node,
 * the engine lab and engine-render.mjs import the source, never this output,
 * so engine-sound-selftest renders the minified module against the source
 * sample for sample and builds a fixture through this plugin.
 *
 * The dev server is untouched (apply: 'build'): it serves the source. The
 * SSR build (`vite build --ssr`, part of `npm run build`) runs it too, with
 * the SSR target; that bundle neither emits nor runs the worklet.
 */

import { readFile } from 'node:fs/promises';
import { basename, relative } from 'node:path';

import { normalizePath, transformWithEsbuild } from 'vite';

/** The one import this plugin owns: Game.js's `./engineWorklet.js?url`. */
const WORKLET_URL_IMPORT = /[\\/]resources[\\/]js[\\/]game[\\/]engineWorklet\.js\?url$/;

/**
 * The worklet's source minified with the options Vite gives its own chunks
 * (vite:esbuild-transpile), minus the source map.
 *
 * @param {string} code
 * @param {string} file the source path (esbuild's file name in messages)
 * @param {string|string[]|false} target the build's esbuild target
 * @returns {Promise<string>}
 */
export async function minifyWorklet(code, file, target) {
    const result = await transformWithEsbuild(code, file, {
        charset: 'utf8',
        loader: 'js',
        format: 'esm',
        target: target || undefined,
        supported: { 'dynamic-import': true, 'import-meta': true },
        minify: true,
        treeShaking: true,
        sourcemap: false,
    });

    return result.code;
}

/**
 * Vite plugin: emit the engine worklet minified.
 *
 * @param {{include?: RegExp}} [options] which `?url` import ids to take over
 * @returns {import('vite').Plugin}
 */
export function workletMinify({ include = WORKLET_URL_IMPORT } = {}) {
    let root = process.cwd();
    let target = 'es2022';

    return {
        name: 'padok-worklet-minify',
        apply: 'build',
        // Ahead of vite:asset, whose load would emit the file as it is on disk.
        enforce: 'pre',
        configResolved(config) {
            root = config.root;
            target = config.build.target;
        },
        async load(id) {
            if (!include.test(id)) {
                return null;
            }
            const file = id.slice(0, id.lastIndexOf('?'));
            this.addWatchFile(file);
            const referenceId = this.emitFile({
                type: 'asset',
                name: basename(file),
                // The manifest key, as vite:asset spells it for a `?url` import.
                originalFileName: normalizePath(relative(root, file)),
                source: await minifyWorklet(await readFile(file, 'utf8'), file, target),
            });

            // Vite's own `?url` placeholder: its renderChunk writes the asset's
            // URL under the base in its place and lists the asset for the
            // manifest entry of the importing chunk.
            return { code: `export default ${JSON.stringify(`__VITE_ASSET__${referenceId}__`)};`, moduleSideEffects: false };
        },
    };
}
