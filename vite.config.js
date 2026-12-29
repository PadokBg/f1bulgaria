import { defineConfig } from 'vite';
import laravel from 'laravel-vite-plugin';
import vue from '@vitejs/plugin-vue';
import { glslCommentStrip } from './scripts/game/glsl-comment-strip.mjs';
import { workletMinify } from './scripts/game/worklet-minify.mjs';

/** Small game modules the page shares with the lazy Game chunk or with its own lazy dialogs. They import nothing outside this list (see manualChunks). */
const PAGE_SHARED_GAME_MODULES = ['keyboard.js', 'onboardStyle.js', 'format.js', 'bgFormat.js', 'natureFiles.js'];

/**
 * Browsers the client JavaScript targets: the floor the game's WebGL2 already
 * sets (Safari 15 is the first Safari with WebGL2, and every device on iOS 14
 * can update to iOS 15). Vite's default ('modules': Safari 14, Chrome 87)
 * down-levels every #private method and field into WeakMap/WeakSet helpers:
 * 6.8 KB gzip of the lazy Game chunk (step 7, W0.1). What Safari 15 lacks
 * (class static blocks) esbuild keeps lowering. Only the game chunks use
 * syntax the old floor lowered, so the content pages ship the same code; the
 * SSR bundle keeps Vite's Node default.
 */
const CLIENT_BUILD_TARGET = ['es2022', 'chrome94', 'edge94', 'firefox93', 'safari15'];

/**
 * The CSS stays on Vite's default floor (its 'modules' browsers): the content
 * pages are not WebGL2-only, and Safari 14.0 has no `inset`, which the old
 * floor expands into top/right/bottom/left (every `inset-0` overlay, the
 * dropdowns' click-outside layer among them). Without it cssTarget follows
 * build.target.
 */
const CLIENT_CSS_TARGET = ['chrome87', 'edge88', 'firefox78', 'safari14'];

export default defineConfig(({ isSsrBuild }) => ({
    // SSR bundle-ът е самодостатъчен: без това Vite externalize-ва vue и
    // @inertiajs/vue3, демонът иска жив node_modules по време на работа и
    // `npm ci --omit=dev` го чупи с ERR_MODULE_NOT_FOUND.
    ssr: {
        noExternal: true,
    },
    // Тези леки game модули се делят СТАТИЧНО между страницата на играта и
    // lazy game chunk-а (Game.js). Без собствени chunks Rollup сгъва цялата
    // страница в споделен `_Index` chunk — тя изпада от Vite manifest-а и
    // @vite() в blade-а гърми с 500. Само за клиентския билд.
    build: isSsrBuild
        ? {}
        : {
            target: CLIENT_BUILD_TARGET,
            cssTarget: CLIENT_CSS_TARGET,
            rollupOptions: {
                output: {
                    manualChunks: (id) => {
                        const normalized = id.replaceAll('\\', '/');

                        if (normalized.includes('resources/js/game/device.js')) {
                            return 'game-device';
                        }

                        if (normalized.includes('resources/js/game/circuits.js')) {
                            return 'game-circuits';
                        }

                        // Tiny leaf modules both sides import (the page's V key
                        // and camera cards, the HUD's timing colours, the numbers
                        // in Bulgarian): one chunk for all of them. GamePageTest
                        // lists every shared module and fails when one is
                        // missing here.
                        if (PAGE_SHARED_GAME_MODULES.some((file) => normalized.endsWith(`resources/js/game/${file}`))) {
                            return 'game-page-shared';
                        }

                        return undefined;
                    },
                },
            },
        },
    plugins: [
        // The comments inside `/* glsl */` shader literals of resources/js/game
        // would otherwise ship verbatim in the lazy Game chunk (GamePageTest's
        // 520 000 B gzip ceiling); glsl-comment-strip-selftest pins the rules.
        // It fails the build when stripping breaks a string anchor of the
        // shader patches (the game would otherwise quietly drop that feature).
        glslCommentStrip(),
        // The engine's AudioWorklet module: Game.js imports it with `?url`,
        // and Vite copies such an asset as it is on disk (56 KB with its
        // comments). It ships minified, by the first „Карай“ (step 7, W2.3;
        // engine-sound-selftest renders it against the source).
        workletMinify(),
        laravel({
            input: 'resources/js/app.js',
            ssr: 'resources/js/ssr.js',
            refresh: true,
        }),
        vue({
            template: {
                transformAssetUrls: {
                    base: null,
                    includeAbsolute: false,
                },
            },
        }),
    ],
}));
