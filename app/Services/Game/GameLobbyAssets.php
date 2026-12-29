<?php

declare(strict_types=1);

namespace App\Services\Game;

use Illuminate\Foundation\Vite;
use Illuminate\Http\Request;
use JsonException;
use Throwable;

/**
 * The URLs the game lobby warms while a visitor reads it (lobbyPrefetch.js,
 * 3 s after the lobby shows): the lazy Game chunk, the engine's AudioWorklet
 * module and the car model. The warm-up is a plain low-priority fetch() into
 * the HTTP cache, never an import(), so each URL must be exactly the one the
 * game requests later:
 *
 * - the Game chunk: the one `_Game-<hash>.js` among the game page's dynamic
 *   imports in the Vite manifest (GamePageTest's chunk ceiling finds it the
 *   same way), at the URL Laravel's Vite gives it, the base the page's own
 *   chunks load from;
 * - the worklet: its manifest entry (Game.js imports it with `?url`);
 * - the car: PADOK_CAR_BOOT.url as the generated carBoot.generated.js spells
 *   it (scripts/game/sync-car-contract.mjs; the ?v= is the GLB's content
 *   hash), the very string the game's loader requests.
 *
 * Only paths on the page's own origin are handed over: from an asset host
 * elsewhere (ASSET_URL) a warm-up would cost a second download, not save one.
 * A URL that cannot be resolved is null and the page skips it (the Vite dev
 * server, no build, a renamed entry). Nothing here throws: the warm-up is a
 * bonus, never an error.
 */
class GameLobbyAssets
{
    /** The game page: its dynamic imports name the Game chunk. */
    private const PAGE_ENTRY = 'resources/js/Pages/Game/Index.vue';

    private const GAME_CHUNK_KEY = '/^_Game-[\w-]+\.js$/';

    private const WORKLET_ENTRY = 'resources/js/game/engineWorklet.js';

    /** Laravel's Vite reads public/build/manifest.json: the app never changes its build directory. */
    private const MANIFEST = 'build/manifest.json';

    /** Under resources/: generated from the GLB by sync-car-contract.mjs. */
    private const CAR_BOOT = 'js/game/carBoot.generated.js';

    private const CAR_URL_PATTERN = '#"url":\s*"(/game-models/[A-Za-z0-9._-]+\.glb\?v=[0-9a-f]{8,64})"#';

    public function __construct(private readonly Vite $vite) {}

    /**
     * @return array{chunk: string|null, worklet: string|null, car: string|null}
     */
    public function urls(Request $request): array
    {
        $origin = $request->getSchemeAndHttpHost();
        $keys = $this->manifestKeys();

        return [
            'chunk' => $this->viteAsset($keys['chunk'], $origin),
            'worklet' => $this->viteAsset($keys['worklet'], $origin),
            'car' => $this->carUrl(),
        ];
    }

    /**
     * The manifest keys of the Game chunk and the worklet, or null each.
     * The Vite dev server has no chunks to name.
     *
     * @return array{chunk: string|null, worklet: string|null}
     */
    private function manifestKeys(): array
    {
        $keys = ['chunk' => null, 'worklet' => null];
        $path = public_path(self::MANIFEST);

        if ($this->vite->isRunningHot() || ! is_file($path)) {
            return $keys;
        }

        try {
            $manifest = json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            return $keys;
        }

        if (! is_array($manifest)) {
            return $keys;
        }

        $imports = $manifest[self::PAGE_ENTRY]['dynamicImports'] ?? [];
        $chunks = is_array($imports)
            ? array_values(array_unique(array_filter($imports, fn (mixed $key): bool => is_string($key) && preg_match(self::GAME_CHUNK_KEY, $key) === 1)))
            : [];

        // Two candidates means the build no longer looks the way this lookup
        // assumes: warming the wrong one would only waste the visitor's data.
        if (count($chunks) === 1 && isset($manifest[$chunks[0]]['file'])) {
            $keys['chunk'] = $chunks[0];
        }

        if (isset($manifest[self::WORKLET_ENTRY]['file'])) {
            $keys['worklet'] = self::WORKLET_ENTRY;
        }

        return $keys;
    }

    /** The asset's URL as the page's own chunks get theirs, as a path on this origin. */
    private function viteAsset(?string $key, string $origin): ?string
    {
        if ($key === null) {
            return null;
        }

        try {
            $url = (string) $this->vite->asset($key);
        } catch (Throwable) {
            return null;
        }

        return $this->sameOriginPath($url, $origin);
    }

    private function sameOriginPath(string $url, string $origin): ?string
    {
        if (str_starts_with($url, '/') && ! str_starts_with($url, '//')) {
            return $url;
        }

        $prefix = $origin.'/';

        if ($origin === '' || strncasecmp($url, $prefix, strlen($prefix)) !== 0) {
            return null;
        }

        return substr($url, strlen($origin));
    }

    /** PADOK_CAR_BOOT.url, when the generated module names a GLB that is there. */
    private function carUrl(): ?string
    {
        $boot = resource_path(self::CAR_BOOT);

        if (! is_file($boot) || preg_match(self::CAR_URL_PATTERN, (string) file_get_contents($boot), $match) !== 1) {
            return null;
        }

        $file = public_path(ltrim((string) parse_url($match[1], PHP_URL_PATH), '/'));

        return is_file($file) ? $match[1] : null;
    }
}
