<?php

declare(strict_types=1);

use App\Services\Game\GameLobbyAssets;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\URL;
use Inertia\Testing\AssertableInertia as Assert;

/*
 * Step 7 W1.16: the URLs the game lobby warms into the HTTP cache
 * (lobbyPrefetch.js, GameLobbyAssets). A warm-up only pays off
 * under the exact URL the game requests later, so: the Game chunk and the
 * engine worklet as the Vite manifest names them, the car as the generated
 * boot module spells it, all as paths on the page's own origin.
 *
 * Every case runs against a scratch public/ (usePublicPath) with a manifest
 * of its own; the build check copies the real manifest there. None of them
 * reads or writes public/build or public/hot.
 */

beforeEach(function () {
    config(['features.game' => true]);
    $this->scratchDirs = [];
});

afterEach(function () {
    foreach ($this->scratchDirs as $dir) {
        File::deleteDirectory($dir);
    }
});

/** The car's URL as carBoot.generated.js spells it (what the game's loader requests). */
function lobbyAssetsCarUrl(): string
{
    preg_match('#"url":\s*"([^"]+)"#', (string) file_get_contents(resource_path('js/game/carBoot.generated.js')), $match);

    return $match[1];
}

/**
 * A manifest shaped like a real build, complete enough for the page's own
 *
 * @vite tags: the game page with its lazy Game chunk among other dynamic
 * imports, and the worklet as a `?url` asset of that chunk.
 *
 * @return array<string, array<string, mixed>>
 */
function lobbyAssetsManifest(): array
{
    return [
        'resources/js/app.js' => ['file' => 'assets/app-Ab12.js', 'src' => 'resources/js/app.js', 'isEntry' => true],
        'resources/js/Pages/Game/Index.vue' => [
            'file' => 'assets/Index-Cd34.js',
            'src' => 'resources/js/Pages/Game/Index.vue',
            'isDynamicEntry' => true,
            'imports' => ['resources/js/app.js'],
            'dynamicImports' => ['resources/js/game/shareCard.js', '_Game-Ef_5-6.js', 'resources/js/Pages/Game/LapAnalysis.vue'],
        ],
        'resources/js/game/shareCard.js' => ['file' => 'assets/shareCard-Ij90.js', 'src' => 'resources/js/game/shareCard.js', 'isDynamicEntry' => true],
        'resources/js/Pages/Game/LapAnalysis.vue' => ['file' => 'assets/LapAnalysis-Kl12.js', 'src' => 'resources/js/Pages/Game/LapAnalysis.vue', 'isDynamicEntry' => true],
        '_Game-Ef_5-6.js' => ['file' => 'assets/Game-Ef_5-6.js', 'name' => 'Game', 'isDynamicEntry' => true, 'imports' => ['resources/js/app.js'], 'assets' => ['assets/engineWorklet-Gh78.js']],
        'resources/js/game/engineWorklet.js' => ['file' => 'assets/engineWorklet-Gh78.js', 'src' => 'resources/js/game/engineWorklet.js'],
    ];
}

/**
 * A scratch public/ for this test: build/manifest.json (an array, raw JSON
 * text or nothing), the car's GLB unless `car` is false, and a `hot` file
 * for the Vite dev server: `true` puts it on this page's own origin, a
 * string is the dev server's URL.
 *
 * @param  array<string, mixed>|string|null  $manifest
 */
function lobbyAssetsPublicDir(object $test, array|string|null $manifest, bool $car = true, bool|string $hot = false): string
{
    $dir = sys_get_temp_dir().DIRECTORY_SEPARATOR.'padok-lobby-assets-'.bin2hex(random_bytes(6));
    $test->scratchDirs[] = $dir;
    File::ensureDirectoryExists($dir.'/build');

    if ($manifest !== null) {
        File::put($dir.'/build/manifest.json', is_string($manifest) ? $manifest : json_encode($manifest, JSON_THROW_ON_ERROR));
    }

    if ($car) {
        $glb = $dir.parse_url(lobbyAssetsCarUrl(), PHP_URL_PATH);
        File::ensureDirectoryExists(dirname($glb));
        File::put($glb, 'glTF');
    }

    if ($hot !== false) {
        File::put($dir.'/hot', $hot === true ? request()->getSchemeAndHttpHost() : $hot);
    }

    app()->usePublicPath($dir);

    return $dir;
}

/** @return array{chunk: string|null, worklet: string|null, car: string|null} */
function lobbyAssetsUrls(): array
{
    return app(GameLobbyAssets::class)->urls(request());
}

it('подава на лобито адресите на Game чънка, worklet-а и колата точно както играта ги иска', function () {
    lobbyAssetsPublicDir($this, lobbyAssetsManifest());

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->component('Game/Index')
            ->where('lobbyAssets', [
                'chunk' => '/build/assets/Game-Ef_5-6.js',
                'worklet' => '/build/assets/engineWorklet-Gh78.js',
                'car' => lobbyAssetsCarUrl(),
            ])
        );

    // The generated module's spelling: a same-origin path with the GLB's
    // content hash (lobbyPrefetch.js accepts nothing else).
    expect(lobbyAssetsCarUrl())->toMatch('#^/game-models/padok-car\.glb\?v=[0-9a-f]{8}$#');

    // A faked Vite (withoutVite) names no chunk: the page still renders and
    // the lobby simply warms the car only.
    $this->withoutVite()
        ->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('lobbyAssets', ['chunk' => null, 'worklet' => null, 'car' => lobbyAssetsCarUrl()]));
});

it('без build, с Vite dev сървъра или с непознат manifest не дава адреси на чънкове, но колата остава', function (array|string|null $manifest, bool|string $hot) {
    lobbyAssetsPublicDir($this, $manifest, hot: $hot);

    expect(lobbyAssetsUrls())->toBe(['chunk' => null, 'worklet' => null, 'car' => lobbyAssetsCarUrl()]);
})->with([
    'no build' => [null, false],
    // On the page's own origin only the hot-mode check stands between the
    // lobby and dev-server paths ('/_Game-….js') that no build has.
    'the Vite dev server on this origin' => [lobbyAssetsManifest(), true],
    'the Vite dev server on its own port' => [lobbyAssetsManifest(), 'http://127.0.0.1:5173'],
    'a broken manifest' => ['{"resources/js/app.js": ', false],
    'not an object' => ['"manifest"', false],
    'no game page' => [['resources/js/app.js' => ['file' => 'assets/app-Ab12.js']], false],
    'dynamic imports that are not a list' => [['resources/js/Pages/Game/Index.vue' => ['file' => 'assets/Index-Cd34.js', 'dynamicImports' => '_Game-Ef_5-6.js']], false],
]);

it('при два кандидата за Game чънк не загрява нищо, а липсващ worklet или GLB не спира останалото', function () {
    $manifest = lobbyAssetsManifest();
    $manifest['resources/js/Pages/Game/Index.vue']['dynamicImports'][] = '_Game-Zz99.js';
    $manifest['_Game-Zz99.js'] = ['file' => 'assets/Game-Zz99.js'];
    unset($manifest['resources/js/game/engineWorklet.js']);
    lobbyAssetsPublicDir($this, $manifest);

    expect(lobbyAssetsUrls())->toBe(['chunk' => null, 'worklet' => null, 'car' => lobbyAssetsCarUrl()]);

    // The same key twice (Rollup lists a module once per import site) is one chunk.
    $manifest = lobbyAssetsManifest();
    $manifest['resources/js/Pages/Game/Index.vue']['dynamicImports'][] = '_Game-Ef_5-6.js';
    lobbyAssetsPublicDir($this, $manifest, car: false);

    expect(lobbyAssetsUrls())->toBe([
        'chunk' => '/build/assets/Game-Ef_5-6.js',
        'worklet' => '/build/assets/engineWorklet-Gh78.js',
        // No GLB on disk: nothing to warm.
        'car' => null,
    ]);
});

it('не загрява чънкове от друг хост (ASSET_URL), а от собствения си адрес — да', function () {
    lobbyAssetsPublicDir($this, lobbyAssetsManifest());

    URL::useAssetOrigin('https://cdn.example.com');
    expect(lobbyAssetsUrls())->toBe(['chunk' => null, 'worklet' => null, 'car' => lobbyAssetsCarUrl()]);

    // An asset origin on this page's own host keeps the paths: a
    // subdirectory install keeps its prefix, which the browser requests too.
    URL::useAssetOrigin(request()->getSchemeAndHttpHost().'/padok');
    expect(lobbyAssetsUrls())->toBe([
        'chunk' => '/padok/build/assets/Game-Ef_5-6.js',
        'worklet' => '/padok/build/assets/engineWorklet-Gh78.js',
        'car' => lobbyAssetsCarUrl(),
    ]);
});

it('с истинския build адресите са файловете, които играта наистина иска', function () {
    // GAME_BUILD_DIR as for the chunk ceilings (GamePageTest); skipped without a client build.
    $buildDir = rtrim((string) (getenv('GAME_BUILD_DIR') ?: public_path('build')), '/\\');
    if (! is_file($buildDir.'/manifest.json')) {
        $this->markTestSkipped("no client build at {$buildDir} (run npx vite build)");
    }
    $manifest = json_decode((string) file_get_contents($buildDir.'/manifest.json'), true, flags: JSON_THROW_ON_ERROR);
    $realCar = public_path(ltrim((string) parse_url(lobbyAssetsCarUrl(), PHP_URL_PATH), '/'));
    lobbyAssetsPublicDir($this, $manifest);

    $urls = $this->get(route('game'))->assertOk()->viewData('page')['props']['lobbyAssets'];

    expect($urls['chunk'])->toMatch('#^/build/assets/Game-[\w-]+\.js$#')
        ->and($urls['worklet'])->toMatch('#^/build/assets/engineWorklet-[\w-]+\.js$#')
        ->and($urls['car'])->toBe(lobbyAssetsCarUrl())
        ->and($realCar)->toBeFile();

    $built = fn (string $url): string => $buildDir.'/'.substr($url, strlen('/build/'));
    expect($built($urls['chunk']))->toBeFile()
        ->and($built($urls['worklet']))->toBeFile();

    // The game page's chunk imports exactly this file, relative to itself, so
    // the browser resolves it to the warmed URL.
    $page = (string) file_get_contents($buildDir.'/'.$manifest['resources/js/Pages/Game/Index.vue']['file']);
    expect($page)->toContain('import("./'.basename($urls['chunk']).'")');

    // The worklet's and the car's URLs are spelled out in the Game chunk or
    // one of the chunks it loads lazily: the strings their loaders request.
    $gameKey = array_search(substr($urls['chunk'], strlen('/build/')), array_map(fn (array $entry): ?string => $entry['file'] ?? null, $manifest), true);
    $sources = collect([$gameKey, ...($manifest[$gameKey]['dynamicImports'] ?? [])])
        ->map(fn (string $key): string => (string) file_get_contents($buildDir.'/'.$manifest[$key]['file']))
        ->implode("\n");
    expect($sources)->toContain('"'.$urls['worklet'].'"')
        ->and($sources)->toContain(lobbyAssetsCarUrl());
});
