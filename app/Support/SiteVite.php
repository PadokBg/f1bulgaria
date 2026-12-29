<?php

namespace App\Support;

use Illuminate\Foundation\Vite;

/**
 * Laravel's Vite, except that the prefetch it prints for the whole site
 * (Vite::prefetch in AppServiceProvider) leaves out what only the game needs:
 * its page, the Game chunk, their lazy chunks and styles, about 85 % of the
 * bytes. Everything another page can reach stays in.
 *
 * Laravel builds the prefetch list by following `dynamicImports` in the build
 * manifest and reads that key for nothing else, so cutting the ways into the
 * game's chunks there is enough. The chunks keep their entries: the game's own
 * script, style and preload tags do not change.
 */
class SiteVite extends Vite
{
    private const GAME_PAGE = 'resources/js/Pages/Game/Index.vue';

    /**
     * Beside the parent's cache of the same files, for as long as it lives.
     *
     * @var array<string, array<string, array<string, mixed>>>
     */
    private static array $siteManifests = [];

    /**
     * @param  string  $buildDirectory
     * @return array<string, array<string, mixed>>
     */
    protected function manifest($buildDirectory)
    {
        return self::$siteManifests[$this->manifestPath($buildDirectory)]
            ??= $this->withoutWaysIntoTheGame(parent::manifest($buildDirectory));
    }

    /**
     * @param  array<string, array<string, mixed>>  $manifest
     * @return array<string, array<string, mixed>>
     */
    private function withoutWaysIntoTheGame(array $manifest): array
    {
        if (! isset($manifest[self::GAME_PAGE])) {
            return $manifest;
        }

        $entries = array_filter($manifest, fn (array $chunk): bool => $chunk['isEntry'] ?? false);

        // app.js globs every file under Pages/, so it also names the parts
        // that the game's page keeps beside itself (LapAnalysis.vue). Another
        // page in that folder (the announcement) is not reached from the game.
        $gamePages = array_filter(
            array_keys($this->reachable([self::GAME_PAGE], array_diff_key($manifest, $entries))),
            fn (string $key): bool => dirname($key) === dirname(self::GAME_PAGE),
        );

        $site = $manifest;

        foreach (array_keys($entries) as $entry) {
            $site[$entry]['dynamicImports'] = array_values(array_diff($manifest[$entry]['dynamicImports'] ?? [], $gamePages));
        }

        $siteChunks = $this->reachable(array_keys($entries), $site);

        foreach ($site as $key => $chunk) {
            if (isset($chunk['dynamicImports'])) {
                $site[$key]['dynamicImports'] = array_values(array_filter(
                    $chunk['dynamicImports'],
                    fn (string $import): bool => isset($siteChunks[$import]),
                ));
            }
        }

        return $site;
    }

    /**
     * The given chunks and all that they import, at once or lazily.
     *
     * @param  list<string>  $keys
     * @param  array<string, array<string, mixed>>  $manifest
     * @return array<string, true>
     */
    private function reachable(array $keys, array $manifest): array
    {
        $reached = [];

        while (($key = array_pop($keys)) !== null) {
            if (isset($reached[$key]) || ! isset($manifest[$key])) {
                continue;
            }

            $reached[$key] = true;

            array_push($keys, ...$manifest[$key]['imports'] ?? [], ...$manifest[$key]['dynamicImports'] ?? []);
        }

        return $reached;
    }
}
