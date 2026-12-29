<?php

use App\Support\SiteVite;
use Illuminate\Foundation\Vite;
use Illuminate\Support\Facades\File;

beforeEach(function () {
    $this->scratchDirs = [];
});

afterEach(function () {
    foreach ($this->scratchDirs as $dir) {
        File::deleteDirectory($dir);
    }
});

/**
 * A small build with every kind of chunk the prefetch meets. The file names
 * say who needs them: `site-` some page outside the game, `game-` the game only.
 *
 * @return array<string, array<string, mixed>>
 */
function sitePrefetchManifest(): array
{
    $pages = 'resources/js/Pages';

    return [
        'resources/js/app.js' => ['file' => 'assets/app.js', 'src' => 'resources/js/app.js', 'isEntry' => true, 'css' => ['assets/app.css'], 'dynamicImports' => [
            "{$pages}/Home.vue", "{$pages}/Quiz/Index.vue", "{$pages}/Game/Announcement.vue", "{$pages}/Game/Index.vue", "{$pages}/Game/LapAnalysis.vue",
        ]],
        "{$pages}/Home.vue" => ['file' => 'assets/site-home.js', 'src' => "{$pages}/Home.vue", 'isDynamicEntry' => true, 'imports' => ['resources/js/app.js', '_layout.js'], 'css' => ['assets/site-home.css']],
        "{$pages}/Quiz/Index.vue" => ['file' => 'assets/site-quiz.js', 'src' => "{$pages}/Quiz/Index.vue", 'isDynamicEntry' => true, 'imports' => ['resources/js/app.js', '_layout.js'], 'dynamicImports' => ['resources/js/shareCard.js']],
        "{$pages}/Game/Announcement.vue" => ['file' => 'assets/site-announcement.js', 'src' => "{$pages}/Game/Announcement.vue", 'isDynamicEntry' => true, 'imports' => ['resources/js/app.js', '_layout.js', '_countdown.js']],
        "{$pages}/Game/Index.vue" => ['file' => 'assets/game-page.js', 'src' => "{$pages}/Game/Index.vue", 'isDynamicEntry' => true, 'imports' => ['resources/js/app.js', '_layout.js', '_countdown.js', '_device.js'], 'css' => ['assets/game-page.css'], 'dynamicImports' => [
            '_Game.js', 'resources/js/shareCard.js', "{$pages}/Game/LapAnalysis.vue",
        ]],
        "{$pages}/Game/LapAnalysis.vue" => ['file' => 'assets/game-lap-analysis.js', 'src' => "{$pages}/Game/LapAnalysis.vue", 'isDynamicEntry' => true, 'imports' => ['_charts.js']],
        '_Game.js' => ['file' => 'assets/game-engine.js', 'isDynamicEntry' => true, 'imports' => ['resources/js/app.js', '_device.js', '_three.js'], 'css' => ['assets/game-engine.css'], 'dynamicImports' => ['_ultra.js']],
        '_ultra.js' => ['file' => 'assets/game-ultra.js', 'isDynamicEntry' => true, 'imports' => ['_three.js', '_Game.js']],
        '_three.js' => ['file' => 'assets/game-three.js'],
        '_device.js' => ['file' => 'assets/game-device.js'],
        '_charts.js' => ['file' => 'assets/game-charts.js'],
        '_countdown.js' => ['file' => 'assets/site-countdown.js'],
        '_layout.js' => ['file' => 'assets/site-layout.js', 'css' => ['assets/site-layout.css']],
        'resources/js/shareCard.js' => ['file' => 'assets/site-share-card.js', 'src' => 'resources/js/shareCard.js', 'isDynamicEntry' => true],
    ];
}

/** @param array<string, array<string, mixed>> $manifest */
function sitePrefetchBuild(object $test, array $manifest): void
{
    $dir = sys_get_temp_dir().DIRECTORY_SEPARATOR.'padok-site-prefetch-'.bin2hex(random_bytes(6));
    $test->scratchDirs[] = $dir;
    File::ensureDirectoryExists($dir.'/build');
    File::put($dir.'/build/manifest.json', json_encode($manifest, JSON_THROW_ON_ERROR));

    app()->usePublicPath($dir);
}

/** Laravel's own class with the settings the app gives its Vite (Livewire adds the attribute). */
function sitePrefetchLaravel(): Vite
{
    return (new Vite)
        ->useScriptTagAttributes(['data-navigate-track' => 'reload'])
        ->useStyleTagAttributes(['data-navigate-track' => 'reload'])
        ->prefetch(3, 'padok:prefetch');
}

/** What @vite prints for a page, by the site's class or by Laravel's. */
function sitePrefetchHtml(string $component = 'Home', ?Vite $vite = null): string
{
    $vite ??= app(Vite::class);
    // One instance prints one page: it remembers what the head preloads.
    $vite->flush();

    return $vite(['resources/js/app.js', "resources/js/Pages/{$component}.vue"])->toHtml();
}

/**
 * The files the printed waterfall asks for, sorted.
 *
 * @return list<string>
 */
function sitePrefetchFiles(string $html): array
{
    expect(preg_match("/loadNext\\(JSON\\.parse\\('(.*?)'\\), 3\\)/", $html, $match))->toBe(1);

    $assets = json_decode(json_decode('"'.$match[1].'"', flags: JSON_THROW_ON_ERROR), true, flags: JSON_THROW_ON_ERROR);

    return collect($assets)->pluck('href')->map(fn (string $url): string => basename($url))->sort()->values()->all();
}

it('извън играта предварително се теглят всички страници и споделеното, но нищо, което трябва само на играта', function () {
    sitePrefetchBuild($this, sitePrefetchManifest());

    // Home's own files are preloaded in the head, so Laravel leaves them out;
    // the rest is every `site-` file, whichever page it belongs to.
    expect(app(Vite::class))->toBeInstanceOf(SiteVite::class)
        ->and(sitePrefetchFiles(sitePrefetchHtml()))->toBe([
            'site-announcement.js', 'site-countdown.js', 'site-quiz.js', 'site-share-card.js',
        ])
        ->and(sitePrefetchFiles(sitePrefetchHtml('Quiz/Index')))->toBe([
            'site-announcement.js', 'site-countdown.js', 'site-home.css', 'site-home.js', 'site-share-card.js',
        ]);
});

it('страницата на играта пази собствените си тагове и не изброява чънковете си', function () {
    sitePrefetchBuild($this, sitePrefetchManifest());

    $html = sitePrefetchHtml('Game/Index');
    [$tags] = explode('window.addEventListener', $html, 2);

    // Its tags are Laravel's, byte for byte.
    expect($tags)->toBe(explode('window.addEventListener', sitePrefetchHtml('Game/Index', sitePrefetchLaravel()), 2)[0])
        ->and($tags)->toContain('assets/game-page.js', 'assets/game-page.css', 'assets/game-device.js')
        ->and(collect(sitePrefetchFiles($html))->filter(fn (string $file): bool => str_starts_with($file, 'game-'))->all())->toBe([]);
});

it('част на играта, която друга страница започне да ползва, остава в подгряването', function () {
    $manifest = sitePrefetchManifest();
    $manifest['resources/js/Pages/Quiz/Index.vue']['dynamicImports'][] = 'resources/js/Pages/Game/LapAnalysis.vue';
    sitePrefetchBuild($this, $manifest);

    expect(sitePrefetchFiles(sitePrefetchHtml()))->toBe([
        'game-charts.js', 'game-lap-analysis.js', 'site-announcement.js', 'site-countdown.js', 'site-quiz.js', 'site-share-card.js',
    ]);
});

it('build без страницата на играта се подгрява точно както го прави Laravel', function () {
    $manifest = sitePrefetchManifest();
    unset($manifest['resources/js/Pages/Game/Index.vue']);
    $manifest['resources/js/app.js']['dynamicImports'] = array_values(array_diff(
        $manifest['resources/js/app.js']['dynamicImports'],
        ['resources/js/Pages/Game/Index.vue'],
    ));
    sitePrefetchBuild($this, $manifest);

    expect(sitePrefetchHtml())->toBe(sitePrefetchHtml(vite: sitePrefetchLaravel()));
});

it('CSP nonce-ът остава на скрипта и на файловете, а Vite dev сървърът не подгрява нищо', function () {
    sitePrefetchBuild($this, sitePrefetchManifest());

    app(Vite::class)->useCspNonce('padok-nonce');
    $html = sitePrefetchHtml();
    expect($html)->toMatch('/<script nonce="padok-nonce">\s*window\.addEventListener\(\'padok:prefetch\'/')
        ->and(substr_count($html, '\\u0022nonce\\u0022:\\u0022padok-nonce\\u0022'))->toBe(count(sitePrefetchFiles($html)));

    File::put(public_path('hot'), 'http://localhost:5173');
    expect(sitePrefetchHtml())->toContain('http://localhost:5173/resources/js/app.js')
        ->not->toContain('padok:prefetch');
});

it('в истинския build началната страница не иска нито един чънк само на играта и пази всички други страници', function () {
    // SiteVite::GAME_PAGE is a path in the source: a moved page must move it too.
    $gamePage = (new ReflectionClassConstant(SiteVite::class, 'GAME_PAGE'))->getValue();
    expect(base_path($gamePage))->toBeFile();

    if (! is_file(public_path('build/manifest.json')) || is_file(public_path('hot'))) {
        $this->markTestSkipped('No client build.');
    }

    $manifest = json_decode((string) file_get_contents(public_path('build/manifest.json')), true, flags: JSON_THROW_ON_ERROR);
    $html = $this->get('/')->assertOk()->getContent();
    $asked = sitePrefetchFiles($html);

    $gameChunk = collect($manifest[$gamePage]['dynamicImports'])->first(fn (string $key): bool => str_starts_with($key, '_Game-'));
    expect($gameChunk)->not->toBeNull()
        ->and($asked)->not->toContain(basename($manifest[$gameChunk]['file']))
        ->and($asked)->not->toContain(basename($manifest[$gamePage]['file']));

    foreach ($manifest['resources/js/app.js']['dynamicImports'] as $page) {
        // LapAnalysis.vue is a part of the game that lies among the pages.
        if (! in_array($page, [$gamePage, 'resources/js/Pages/Game/LapAnalysis.vue'], true)) {
            expect($html)->toContain(basename($manifest[$page]['file']));
        }
    }
});

it('посочена връзка към играта тегли и страницата, която данните ѝ назовават', function () {
    $app = (string) file_get_contents(resource_path('js/app.js'));

    // The menu fetches a pointed page's data; app.js adds its chunk for /game
    // only (every other page's is in the prefetch) and asks the connection first.
    expect($app)->toContain("router.on('prefetched', ({ detail: { response, visit } }) => {")
        ->toContain("if (visit.url.pathname !== '/game' || !prefetchAllowed(navigator)) {")
        ->toContain('pages[`./Pages/${component}.vue`]?.().catch(() => {});')
        ->and((string) file_get_contents(resource_path('js/Layouts/PublicLayout.vue')))->toContain('prefetch="hover"');
});
