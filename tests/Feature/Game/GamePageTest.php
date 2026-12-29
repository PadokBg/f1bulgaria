<?php

declare(strict_types=1);

use App\Models\GameLapRecord;
use App\Models\User;
use Illuminate\Foundation\Vite;
use Illuminate\Support\Facades\Cache;
use Inertia\Testing\AssertableInertia as Assert;

beforeEach(function () {
    config(['features.game' => true]);
    Cache::forget('game.tracks.index');
});

afterEach(function () {
    Cache::forget('game.tracks.index');
});

/** A file under resources/js. */
function gamePageFile(string $file): string
{
    return (string) file_get_contents(resource_path('js/'.$file));
}

/**
 * The /game page's source: Index.vue and the parts it loads lazily (step 7
 * W1 moved the result, the podium, the full pre-start settings and the pause
 * sheet into chunks of their own, critic C3). The pins read the page as one.
 */
function gamePageSource(): string
{
    return implode("\n", array_map('gamePageFile', [
        'Pages/Game/Index.vue',
        'Components/Game/GameResultDialog.vue',
        'Components/Game/GamePodiumDialog.vue',
        'Components/Game/GamePrestartSettings.vue',
        'Components/Game/GamePauseSheet.vue',
        'Components/Game/GameStage.vue',
        'Components/Game/GameDriveNotes.vue',
    ]));
}

/**
 * The first-party modules the given files reach through static imports
 * (paths under resources/js), the files themselves included.
 *
 * @param  list<string>  $files  paths under resources/js
 * @return list<string>
 */
function gamePageStaticModules(array $files): array
{
    $root = str_replace('\\', '/', (string) realpath(resource_path('js')));
    $queue = array_map(fn (string $file): string => $root.'/'.$file, $files);
    $seen = [];
    while ($queue !== []) {
        $file = array_shift($queue);
        if (isset($seen[$file])) {
            continue;
        }
        $seen[$file] = true;
        $source = (string) file_get_contents($file);
        if (str_ends_with($file, '.vue')) {
            preg_match_all('~<script\b[^>]*>(.*?)</script>~s', $source, $blocks);
            $source = implode("\n", $blocks[1]);
        }
        preg_match_all('~^\s*(?:import|export)\b[^;\'"`]*?\bfrom\s*([\'"])([^\'"]+)\1|^\s*import\s*([\'"])([^\'"]+)\3~m', $source, $static);
        foreach (array_filter([...$static[2], ...$static[4]]) as $specifier) {
            if (str_contains($specifier, '?')) {
                continue;
            }
            $base = match (true) {
                str_starts_with($specifier, '@/') => $root.'/'.substr($specifier, 2),
                str_starts_with($specifier, '.') => dirname($file).'/'.$specifier,
                default => null,
            };
            if ($base === null) {
                continue;
            }
            foreach ([$base, $base.'.js', $base.'.vue'] as $candidate) {
                $real = realpath($candidate);
                if ($real !== false && is_file($real)) {
                    $queue[] = str_replace('\\', '/', $real);
                    break;
                }
            }
        }
    }

    return array_map(fn (string $path): string => substr($path, strlen($root) + 1), array_keys($seen));
}

it('връща 404 когато флагът е изключен', function () {
    config(['features.game' => false]);

    $this->get('/game')->assertNotFound();
});

it('показва каталога на пистите', function () {
    $this->get('/game')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->component('Game/Index')
            ->has('tracks')
        );
});

it('подава само метаданни, не самите точки на трасето', function () {
    // Точките са стотици килобайта на писта — ако някога влязат в Inertia
    // отговора, всяко зареждане на страницата ще влачи всички писти наведнъж.
    $this->get('/game')
        ->assertInertia(fn (Assert $page) => $page
            ->has('tracks.0', fn (Assert $track) => $track
                ->has('slug')
                ->has('name')
                ->has('location')
                ->has('length')
                ->has('elevation')
                ->missing('points')
                ->missing('landmarks')
            )
        );
});

it('не гърми когато каталогът липсва', function () {
    // Пресен clone преди `php artisan game:generate-tracks` — страницата
    // трябва да се зареди празна, не да хвърли.
    $index = public_path('game-tracks/index.json');
    $backup = file_exists($index) ? file_get_contents($index) : null;

    if ($backup !== null) {
        unlink($index);
    }

    try {
        $this->get('/game')
            ->assertOk()
            ->assertInertia(fn (Assert $page) => $page->has('tracks', 0));
    } finally {
        if ($backup !== null) {
            file_put_contents($index, $backup);
        }
    }
});

it('крие камерата от кокпита по подразбиране — флагът стига до страницата', function () {
    $this->get('/game')
        ->assertInertia(fn (Assert $page) => $page->where('features.game_cockpit', false));

    config(['features.game_cockpit' => true]);

    $this->get('/game')
        ->assertInertia(fn (Assert $page) => $page->where('features.game_cockpit', true));
});

it('подава на страницата дали влезлият е админ — само той вижда кокпита при изключен флаг', function () {
    $this->actingAs(User::factory()->create(['is_admin' => true]))
        ->get('/game')
        ->assertInertia(fn (Assert $page) => $page->where('auth.user.is_admin', true));

    $this->actingAs(User::factory()->create(['is_admin' => false]))
        ->get('/game')
        ->assertInertia(fn (Assert $page) => $page->where('auth.user.is_admin', false));
});

it('играта не пуска кокпита без разрешение — нито от менюто, нито от C, нито в реплея', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $page = gamePageSource();

    expect($game)->toContain('this.cockpitAllowed = options.allowCockpit === true;')
        ->and(substr_count($game, "mode === 'onboard' && !this.cockpitAllowed"))->toBe(2)
        ->and($game)->toContain("event.code === 'KeyC' && !event.repeat && this.cockpitAllowed")
        ->and($page)->toContain('allowCockpit: cockpitAllowed.value')
        ->and($page)->toContain('page.props.features?.game_cockpit === true || authUser.value?.is_admin === true');
});

it('страницата ползва същите граници и стандарт на зрителното поле като камерата', function () {
    $camera = (string) file_get_contents(resource_path('js/game/camera.js'));
    $page = gamePageSource();

    // Index.vue duplicates CHASE_TUNING on purpose (a static import would pull
    // the camera into the page chunk): the two must not drift apart.
    foreach (['onboardFovMin' => 'ONBOARD_FOV_MIN', 'onboardFovMax' => 'ONBOARD_FOV_MAX', 'onboardFovH' => 'ONBOARD_FOV_FALLBACK', 'onboardFovPilot' => 'ONBOARD_FOV_PILOT'] as $tuning => $constant) {
        preg_match('/\b'.$tuning.':\s*(\d+),/', $camera, $cameraValue);
        preg_match('/const '.$constant.'\s*=\s*(\d+);/', $page, $pageValue);

        expect($cameraValue[1] ?? null)->not->toBeNull()
            ->and($pageValue[1] ?? null)->toBe($cameraValue[1] ?? 'missing');
    }

    // null = "the camera's default": never frozen into every player's storage.
    expect($page)->toContain("case 'haloColumn':")
        ->and($page)->toContain("case 'cameraMotion':")
        ->and($page)->toContain("case 'onboardFov':")
        ->and($page)->toContain("case 'wheelFraming':")
        ->and($page)->toContain("case 'onboardStyle':")
        ->and($page)->toContain('setReducedMotion?.(')
        ->and($page)->toMatch('/haloColumn:\s*null,/')
        ->and($page)->toMatch('/onboardFov:\s*null,/')
        ->and($page)->toMatch('/wheelFraming:\s*null,/')
        ->and($page)->toMatch('/onboardStyle:\s*null,/');
});

it('страницата взима режимите на бордовата камера от onboardStyle.js, не от камерата', function () {
    $page = gamePageSource();

    preg_match('/const applyCockpitCamera = \(instance = game\.value\) => \{(.*?)\n\};/s', $page, $apply);

    // onboardStyle.js is pure data; camera.js would pull three.js into the page chunk.
    expect($page)->toContain("from '@/game/onboardStyle.js'")
        ->and($page)->not->toContain('@/game/camera.js')
        ->and($page)->toContain('return value === null || ONBOARD_STYLE_MODES.includes(value);')
        // What the controls show is the page's own reactive value: Game's
        // getters are not reactive and went stale after a style switch.
        ->and($page)->not->toContain('getHaloColumn?.()')
        ->and($page)->not->toContain('getOnboardFov?.()')
        ->and($page)->toContain('settings.value.haloColumn ?? ONBOARD_STYLES[effectiveStyle.value].haloColumn')
        ->and($page)->toContain("settings.value.onboardFov ?? (effectiveStyle.value === 'pilot' ? ONBOARD_FOV_PILOT : ONBOARD_FOV_FALLBACK)")
        // Reduced motion first (an input to the device default style), then
        // the style, the overrides on top of it, then motion.
        ->and($apply[1] ?? '')->toMatch('/setReducedMotion\?\.\(prefersReducedMotion\.value\);.*?setOnboardStyle\?\.\(settings\.value\.onboardStyle\);.*?setHaloColumn\?\..*?setOnboardFov\?\..*?setCameraMotion\?\./s')
        // A live OS change re-resolves a style the player never chose, in the game too.
        ->and($page)->toMatch('/watch\(prefersReducedMotion, \(reduced\) => \{\s*game\.value\?\.setReducedMotion\?\.\(reduced\);.*?game\.value\?\.setOnboardStyle\?\.\(settings\.value\.onboardStyle\);\s*\}\);/s')
        // Only a different style clears the overrides, in the game too.
        ->and($page)->toMatch('/const selectOnboardStyle = .*?if \(style !== effectiveStyle\.value\) \{\s*settings\.value\.haloColumn = null;\s*settings\.value\.onboardFov = null;\s*instance\?\.setHaloColumn\?\.\(null\);\s*instance\?\.setOnboardFov\?\.\(null\);\s*\}/s')
        // V goes through the game's own key filter.
        ->and($page)->toContain("event.code !== 'KeyV' || !shouldCaptureGameKey(event, game.value?.started === true)")
        ->and($page)->toContain('title="Като по телевизията / Като пилот (V)"');
});

it('визьорът на страницата следва стойностите на режимите', function () {
    $page = gamePageSource();
    $styles = (string) file_get_contents(resource_path('js/game/onboardStyle.js'));

    // The CSS edge opacities mirror ONBOARD_STYLES.*.visor (phones scale the
    // inline opacity by their ratio instead).
    preg_match('/broadcast: Object\.freeze\(\{.*?visor: ([\d.]+),/s', $styles, $broadcast);
    preg_match('/pilot: Object\.freeze\(\{.*?visor: ([\d.]+),/s', $styles, $pilot);
    preg_match('/\.visor \{[^}]*opacity: ([\d.]+);/', $page, $visorCss);
    preg_match('/\.visor-pilot \{[^}]*opacity: ([\d.]+);/', $page, $pilotCss);

    expect($broadcast[1] ?? null)->not->toBeNull()
        ->and($visorCss[1] ?? null)->toBe($broadcast[1] ?? 'missing')
        ->and($pilotCss[1] ?? null)->toBe($pilot[1] ?? 'missing')
        ->and($page)->toContain('const VISOR_PILOT_SCALE = ONBOARD_STYLES.pilot.visor / ONBOARD_STYLES.broadcast.visor;')
        ->and($page)->toContain("case 'visorEffects':")
        ->and($page)->toContain("case 'visorTint':")
        ->and($page)->toMatch('/visorEffects:\s*true,/')
        ->and($page)->toMatch("/visorTint:\s*'auto',/")
        ->and($page)->toContain('instance.setVisorEffects?.(settings.value.visorEffects);')
        ->and($page)->toContain('instance.setVisorTint?.(settings.value.visorTint);')
        ->and($page)->toContain('</kbd> смяна на фолиото')
        // Ultra U2 (U-POST): „Без мигащи ефекти“ (O11) and the lens toggle.
        ->and($page)->toContain("case 'flickerSafe':")
        ->and($page)->toContain("case 'lensFlare':")
        ->and($page)->toMatch('/flickerSafe:\s*null,/')
        ->and($page)->toMatch('/lensFlare:\s*true,/')
        ->and($page)->toContain('instance.setFlickerSafe?.(settings.value.flickerSafe);')
        ->and($page)->toContain('instance.setLensFlare?.(settings.value.lensFlare);')
        ->and($page)->toContain('Без мигащи ефекти')
        ->and($page)->toContain('Отблясъци от слънцето');
});

it('страницата предлага същите изгледи на волана, които кокпитът познава', function () {
    // Step 7 W2.1: the framings live in the cockpit's shared leaf (the Game chunk).
    $cockpit = (string) file_get_contents(resource_path('js/game/cockpitShared.js'));
    $page = gamePageSource();

    // Index.vue lists the framings itself (a static import would pull the
    // cockpit into the page chunk). A value the cockpit does not know would
    // silently fall back to the device default.
    preg_match("/export const WHEEL_FRAMINGS = Object\.freeze\(\[([^\]]*)\]\)/", $cockpit, $cockpitList);
    preg_match('/const WHEEL_FRAMING_OPTIONS = \[(.*?)\n\];/s', $page, $pageList);
    preg_match_all("/'([a-z]+)'/", $cockpitList[1] ?? '', $cockpitValues);
    preg_match_all("/\{ v: '([a-z]+)'/", $pageList[1] ?? '', $pageValues);

    expect($cockpitValues[1])->toBe(['full', 'close'])
        ->and($pageValues[1])->toBe($cockpitValues[1]);
});

it('играта изпълнява настройките на камерата, които страницата подава', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    // The page calls these with optional chaining, so a missing one would
    // silently do nothing. Method names only: formatting and parameter names may change.
    foreach (['setHaloColumn', 'getHaloColumn', 'setOnboardFov', 'getOnboardFov', 'setWheelFraming', 'getWheelFraming', 'setCameraMotion', 'setReducedMotion'] as $method) {
        expect($game)->toMatch('/^\s+'.$method.'\(/m');
    }
});

it('играта изпълнява стила, визьора и референциите за времената, които страницата подава', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    // The living-cockpit calls of the page (optional chaining as above).
    foreach (['setOnboardStyle', 'getOnboardStyle', 'setVisorEffects', 'setVisorTint', 'tearOff', 'setTimingReferences', 'setFlickerSafe', 'setLensFlare'] as $method) {
        expect($game)->toMatch('/^\s+'.$method.'\(/m');
    }
});

it('HUD-ът и воланът оцветяват времената по едно правило и едни референции', function () {
    $page = gamePageSource();

    expect($page)->toContain('timingState(ms, bests.value.sectors_ms[i], minNonNull(userBests.value.sectors_ms[i], sessionBest.sectors[i]))')
        ->and($page)->toContain('timingState(ms, bests.value.lap_ms, minNonNull(userBests.value.lap_ms, sessionBest.lap))')
        // Pushed when the leaderboard loads, when the Game is made, and after every lap.
        ->and($page)->toContain('watch([bests, userBests], () => pushTimingReferences());')
        ->and($page)->toContain('pushTimingReferences(instance);')
        ->and($page)->toMatch('/lapFlashKey\.value\+\+;\s*pushTimingReferences\(\);/')
        ->and($page)->toContain('const raw = values.splits;');
});

it('без разрешение за кокпита играта не строи нищо от бордовата камера', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    // ~0.25-0.4 s of main-thread geometry plus their shader programs, for a
    // view the player cannot open: the cockpit, the grade pass's onboard
    // variant with its visor dirt, and the car body's onboard views.
    // Step 7 W2.1: the cockpit, the visor and its overlay are the
    // cockpitChunk.js chunk, fetched only when allowed, and Game reaches them
    // through that one dynamic import.
    // Step 7 W3a D7-7: the eager load (an onboard start) fetches in the
    // constructor through the one loader; a chase start ('lazy') never does.
    expect($game)->toContain("const importCockpitChunk = () => import('./cockpitChunk.js');")
        ->and($game)->toContain('this.cockpitReady = this.cockpitAllowed && !this.cockpitLoad.lazy ? this.#fetchCockpit() : null;')
        ->and(substr_count($game, "import('./cockpitChunk.js')"))->toBe(1)
        ->and($game)->toContain('onboardViews: this.cockpitAllowed,')
        // Step 7 W5.2: the grade pass is the desktop room's.
        ->and((string) file_get_contents(resource_path('js/game/roomDesktop.js')))->toContain('onboard: game.cockpitAllowed,');
    // The chunk's own modules (cockpit-selftest's CHUNK_OWN, which also checks
    // that the list is complete and that no other game module imports one):
    // Game naming any of them would fold it, and all it imports, back into
    // the Game chunk.
    foreach (['cockpit', 'cockpitActions', 'cockpitDisplay', 'cockpitHands', 'cockpitLayout', 'cockpitLighting', 'cockpitMaterials',
        'cockpitShell', 'cockpitTearOff', 'cockpitWheel', 'visor', 'visorOverlay', 'visorTimeline'] as $module) {
        expect($game)->not->toMatch("~['\"]\\./{$module}\\.js['\"]~", "Game.js names the cockpit chunk's {$module}.js");
    }
});

it('играта държи паузата на страницата — фокусът и видимият таб не я вдигат', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    // The page's pause menu holds the pause; the game's own resume on window
    // focus or a visible tab would otherwise restart the lap behind it.
    expect($game)->toMatch('/^\s+setPauseHold\(/m')
        ->and($game)->toMatch('/this\.onFocus = \(\) => \{\s*if \(!document\.hidden && !this\.pauseHeld\)/')
        ->and($game)->toMatch('/this\.onVisibility = \(\) => \{.*?\} else if \(!this\.pauseHeld\) \{/s')
        // A started game is never left holding an earlier page pause.
        ->and($game)->toMatch('/this\.paused = false;\s+this\.pauseHeld = false;\s+this\.started = true;/')
        // Resizing a stopped game (leaving fullscreen into the pause menu)
        // clears the canvas; the game repaints one still frame.
        ->and($game)->toMatch('/^\s+resize\(\) \{.*?this\.#scheduleStillFrame\(\);\s*\}$/ms');
});

it('десктоп играта влиза на цял екран от „Карай" и излиза в пауза', function () {
    $page = gamePageSource();

    expect($page)->toContain("case 'fullscreen':")
        ->and($page)->toContain('fullscreen: true,')
        // The root, not the stage: teleported result/podium dialogs must stay
        // inside the fullscreen top layer.
        ->and($page)->toContain('document.documentElement.requestFullscreen()')
        ->and($page)->toContain("document.addEventListener('fullscreenchange', onFullscreenChange);")
        ->and($page)->toContain("document.addEventListener('visibilitychange', onImmersiveVisibility);")
        // The fullscreen request is the first work in the "Карай" click.
        ->and($page)->toMatch('/const beginLap = \(\) => \{.*?enterImmersive\(\);.*?instance\.setOpponents\(/s')
        // Hidden controls under the pause menu stay out of the tab order.
        ->and($page)->toContain(':inert="pauseMenuOpen"');
});

it('immersive сцената покрива целия viewport — без position utility, която да я върне в потока', function () {
    $page = gamePageSource();

    // Tailwind emits .relative after .fixed: a static "relative" on the stage
    // would beat a "fixed" utility and leave the stage inside <main>.
    expect($page)->toContain('class="game-stage outline-none"')
        ->and($page)->toMatch("/\\? 'game-stage-immersive'\\s/")
        ->and($page)->toMatch('/\.game-stage-immersive \{\s*position: fixed;\s*inset: 0;\s*z-index: 40;\s*\}/');
});

it('новата графика (visuals v2) е изключена по подразбиране — флагът стига до страницата', function () {
    // The default itself, from the config file: phpunit.xml pins the env
    // off, so a local .env cannot flip the booted value either.
    $features = (string) file_get_contents(config_path('features.php'));
    expect($features)->toContain("'game_visuals_v2' => env('FEATURE_GAME_VISUALS_V2', false),")
        ->and(config('features.game_visuals_v2'))->toBeFalse();

    $this->get('/game')
        ->assertInertia(fn (Assert $page) => $page->where('features.game_visuals_v2', false));

    config(['features.game_visuals_v2' => false]);

    $this->get('/game')
        ->assertInertia(fn (Assert $page) => $page->where('features.game_visuals_v2', false));

    config(['features.game_visuals_v2' => true]);

    $this->get('/game')
        ->assertInertia(fn (Assert $page) => $page->where('features.game_visuals_v2', true));
});

it('при изключен флаг новата графика стига само до админа', function () {
    config(['features.game_visuals_v2' => false]);

    // The page turns it on for an admin whatever the flag says (below): both
    // inputs have to reach it.
    $this->actingAs(User::factory()->create(['is_admin' => true]))
        ->get('/game')
        ->assertInertia(fn (Assert $page) => $page
            ->where('features.game_visuals_v2', false)
            ->where('auth.user.is_admin', true)
        );

    $this->actingAs(User::factory()->create(['is_admin' => false]))
        ->get('/game')
        ->assertInertia(fn (Assert $page) => $page
            ->where('features.game_visuals_v2', false)
            ->where('auth.user.is_admin', false)
        );

    $page = gamePageSource();
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    expect($page)->toContain('page.props.features?.game_visuals_v2 === true || authUser.value?.is_admin === true')
        ->and($page)->toContain('visualsV2: visualsV2.value,')
        // Anything but a literal true (a missing option included) is off.
        ->and($game)->toContain('this.visualsV2 = options.visualsV2 === true;');
});

it('без новата графика играта не пуска нищо от нея — телефонът рисува както досега', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $surface = (string) file_get_contents(resource_path('js/game/surfaceShader.js'));

    // The road patches take the flag (the phone's painted run-off and motion
    // filter compile only with it), and the phone default stays off.
    expect($game)->toContain('visualsV2: this.visualsV2,')
        ->and($surface)->toContain('export const PHONE_VISUALS_V2_DEFAULT = false;')
        // Asphalt maps: on every device only with the flag, and never in
        // rescue (asphaltMapsFor), including a switch to it mid-session.
        ->and($game)->toMatch('/#syncAsphaltTextures\(\) \{.*?const wanted = this\.visualsV2\s*&& asphaltMapsFor\(/s')
        ->and($game)->toMatch('/const asphaltChanged = this\.#syncAsphaltTextures\(\);.*?\|\| asphaltChanged \|\|.*?void this\.#warmup\(\)/s')
        // The per-frame road motion feed reaches the road only with it (road =
        // visualsV2); without it only the desktop gravel takes it (step 7 W2
        // GRAVEL_MOTION), and the phone compiles no S2 at all. The grass and
        // the gravel bind travel objects of their own (the same GLSL), scaled
        // by their map's tiles (the one-set CC0 maps repeat twice per tile).
        ->and($game)->toContain('this.surfaceController.setMotion(alongSpeed, this.presentedFps, residualShutter(frame.shutter, postShutter), this.visualsV2);')
        ->and($surface)->toContain("const gravel = road ? travel : tier === 'B' || tier === 'H' || tier === 'U' ? travel : 0;")
        ->and($surface)->toContain('const grass = road ? travel : 0;')
        ->and($surface)->toContain('patchSurfaceMaterial(material, kind, wanted, uniforms, groundTravel[kind] ?? null);')
        ->and($game)->toContain('this.surfaceController?.setMapTiles(name, tiles[name]);')
        // „Без мигащи ефекти“ needs no flag since step 7 W3a (LD-3 (a)): off,
        // and with no reduced motion, its value is false, so the phone draws
        // as before; the cockpit shade probe takes the same value, and what
        // only the new graphics create (the cars' life, the wet streaks)
        // stays behind the flag. The rival back-face workaround went with
        // car.glb (car wave 4): the P26 mesh is closed.
        ->and($game)->toContain('const flickerSafe = (this.flickerSafeSetting ?? this.reducedMotion === true) === true;')
        ->and($game)->not->toContain('const flickerSafe = this.visualsV2 &&')
        ->and($game)->toContain('this.shadeProbe?.setFlickerSafe(flickerSafe);')
        ->and($game)->toContain('this.shadeProbe?.setFlickerSafe(this.flickerSafe);')
        ->and($game)->toMatch('/this\.raceLifeReady = this\.visualsV2\s*\? Promise\.all\(\[import\(\'\.\/raceLife\.js\'\), import\(\'\.\/wetStreaks\.js\'\)\]\)/')
        ->and($game)->not->toContain('#rivalBackFacesWanted');
});

it('пътят следва нивото на качеството на живо — с rescue решетката и загряване', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    // U1 W2 + W3 land together: setTier without the rescue grid would show
    // two grids on leaving rescue, and a tier change compiles new programs,
    // so it must reach the warm-up (a mid-race compile trips the phone's
    // cadence lock).
    expect($game)->toContain('rescueGrid: this.trackGroup.userData.rescueGrid ?? null,')
        ->and($game)->toContain('autoStage: this.autoQualityStage,')
        ->and($game)->toContain('const surfaceChanged = this.surfaceController?.setTier(tier.surface) === true;')
        ->and($game)->toContain('const tierChanged = !sameRenderTier(tier, this.renderTier);')
        ->and($game)->toMatch('/if \(composerChanged \|\| shadowStructureChanged \|\| cockpitShadingChanged \|\| tierChanged\s*\|\| surfaceChanged \|\| asphaltChanged \|\| carRescueChanged \|\| shadowTierChanged\) \{\s*void this\.#warmup\(\)/')
        // Car wave 4 (W4-6): the rescue tier swaps the cars to stock
        // materials, which compiles programs, so the swap reaches the warm-up.
        ->and($game)->toContain('const carRescueChanged = this.#applyCarRescue();')
        ->and($game)->not->toContain('rivalBackFacesChanged');
});

it('ултра U2: животът на колите идва само с флага, а свързването на пакетите държи', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    preg_match('/#feedParticleMotion\(view, dt\) \{(.*?)\n    \}\n/s', $game, $particleMotion);

    // U-RIG --lazy: raceLife and the wet streaks are their own chunk, loaded
    // only with visualsV2, and the warm-up waits for them (the chunk budget).
    expect($game)->not->toContain("from './raceLife.js'")
        ->and($game)->not->toContain("from './wetStreaks.js'")
        ->and($game)->toContain("Promise.all([import('./raceLife.js'), import('./wetStreaks.js')])")
        ->and($game)->toContain('await this.raceLifeReady;')
        // A failed chunk load (a deploy replaced the hashed files under an
        // open tab) runs the pre-life rig instead of failing `ready`.
        ->and($game)->toMatch("/import\('\.\/wetStreaks\.js'\)\]\)\.then\(\s*\(\[life, streaks\]\) => this\.#attachRaceLife\(life\.createRaceLife, streaks\.createWetStreaks\),\s*\(error\) => \{/")
        // The meter draws only for the 'metered' model (not the pilot's eye),
        // and starts over when it is wanted again.
        ->and($game)->toContain('meter.active = metering;')
        ->and($game)->toContain('atmosphere.dropMeterReadings();')
        // The wet road's sun share (U-ATMOS snapshot → U-ROAD's W2 block).
        ->and($game)->toContain('this.surfaceLighting.sunSpecular = snap.sunSpecular;')
        // The particles' onboard velocity is the chassis' own: _eyeVelocity
        // is written only where a grade pass exists (0 on Low and phones).
        ->and($particleMotion[1] ?? '')->toContain('chassisVelocity(this.particleEyeVelocity,')
        ->and($particleMotion[1] ?? '')->not->toContain('this._eyeVelocity')
        // One name for the exposure meter (U-POST places it, U-ATMOS reads it,
        // calibrate-exposure --meter=game polls game.cameraExposure).
        ->and($game)->not->toContain('this.exposureMeter')
        ->and($game)->toContain("if (this.cameraExposure && (tier === 'M' || tier === 'H' || tier === 'U')) {")
        ->and($game)->toContain('meter.setView(mv);')
        // cockpitLighting reads `rig.weatherLit === true`: a boolean, never 1/0.
        ->and($game)->toContain('rig.weatherLit = this.atmosphere?.weatherLit === true;')
        // The U2 shadow module is its own lazy chunk; the ready chain waits for it,
        // and the constructor's field block keeps the load G5b started (a reset
        // started a second import whose landing warmed up before the car GLB).
        ->and($game)->toContain("import('./cockpitShadeProbe.js')")
        ->and($game)->toContain('return shadowModuleReady.then(() => this.#warmup());')
        ->and($game)->toContain('this.shadowModuleLoad ??= null;');
});

it('всеки отказ на играта минава през панела с текст от failureCopy — без суров текст на грешката', function () {
    $page = gamePageSource();

    // One panel for every failure: the old banner above the track grid showed
    // e.message raw ("Error creating WebGL context.") and could sit off-screen.
    expect($page)->toContain('<GameFailurePanel v-if="failure" :failure="failure" :details="failureDetails" @action="onFailureAction" />')
        ->and($page)->not->toContain('error.value')
        ->and($page)->not->toContain('e.message')
        // The old advice: Brave Shields blamed for a lost context, Chrome
        // offered to Chrome users, Firefox for a driver bug that hits it too.
        ->and($page)->not->toContain('изключи щитовете')
        ->and($page)->not->toContain('(Firefox)')
        ->and($page)->not->toContain('Опитай с друг браузър')
        ->and($page)->toContain("instance.contextLost === true ? 'context_lost' : instance.shaderFailed === true ? 'shader_failed' : 'render_failed'")
        ->and($page)->toContain('handleFailure(copy, { instance, clientId: currentClientId(), endRun: true });');
});

it('пробата на WebGL2 е преди чънка на играта, а изтрит чънк предлага презареждане', function () {
    $page = gamePageSource();

    $probe = strpos($page, 'webglProbeResult = probeWebGL();');
    $import = strpos($page, 'importGameModule().then(');

    expect($probe)->toBeInt()
        ->and($import)->toBeInt()
        ->and($probe)->toBeLessThan($import)
        // A deploy deletes the hashed chunks an open page points at.
        ->and($page)->toContain("isChunkLoadError(cause) ? tagFailure('chunk_load_failed', cause, 'import') : tagFailure('unknown', cause, 'import_eval')")
        // Blink explains a failed creation only through this event.
        ->and($page)->toContain('const creation = watchContextCreation(canvas.value);')
        // An idle load timeout (visible time only) and the frame watchdog.
        ->and($page)->toContain('isLoadStalled({ now, lastProgressAt: loadWatch.lastProgressAt, visibleSince, previousCheckAt, visible, thresholdMs: loadLimitMs })')
        // The chunk import reports nothing until it settles: its own, longer limit.
        ->and($page)->toContain('const loadLimitMs = loadWatch?.importPending ? IMPORT_IDLE_TIMEOUT_MS : LOAD_IDLE_TIMEOUT_MS;')
        ->and($page)->toContain('thresholdMs: instance.lowPower === true ? LOW_POWER_FRAME_STALL_MS : FRAME_STALL_MS,')
        ->and($page)->toContain('lastFrameAt: instance.lastFrame,')
        ->and($page)->toContain('await Promise.race([instance.ready, loadTimeout]);');
});

it('повторният опит пази бележката и дуела — не ги губи в нулирането', function () {
    $page = gamePageSource();

    // The notice used to be set before startGame and wiped by its own reset.
    preg_match('/const startGame = async \(track, rivalUserId = null, raceRivalUserId = null, \{ notice = null, rebuild = false, raceBoard = null, resume = null \} = \{\}\) => \{(.*?)\n    try \{/s', $page, $head);

    expect($head[1] ?? '')->toMatch('/failure\.value = null;.*recoveryNotice\.value = notice;.*failureTrack = \{ track, rivalUserId, raceRivalUserId, raceBoard \};/s')
        // Step 7 W5.4: every retry starts through one helper, which carries the duel and the board:
        // a rebuild, one held under the result, the lighter look, the panel's button and the lite offer.
        ->and($page)->toContain('const startAgain = (options) => void startGame(failureTrack.track, failureTrack.rivalUserId, failureTrack.raceRivalUserId, { ...options, raceBoard: failureTrack.raceBoard });')
        ->and(preg_match_all('/startGame\((?:target|failureTrack)\.track/', $page))->toBe(1)
        ->and($page)->toContain('startAgain({ notice: RECOVERY_COPY.rebuilt, rebuild: stillOnStage, resume });')
        ->and($page)->toMatch('/const runDeferredRebuild = \(\) => \{.*?startAgain\(\{\s*notice: RECOVERY_COPY\.rebuilt,\s*rebuild: true,/s')
        ->and($page)->toContain('startAgain({ notice: RECOVERY_COPY.safeRetry, rebuild: onStage });')
        ->and($page)->toMatch('/const onFailureAction = \(id\) => \{.*?\n    startAgain\(\);\n\};/s')
        ->and($page)->toContain('startAgain({ rebuild: true, resume: resumeOf({ stage: runtimeStage(), mode: rivals.value }) });');
});

it('изгубен контекст се строи наново на нов canvas и никога в цикъл', function () {
    $page = gamePageSource();
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    // dispose() forces the old context lost: a new renderer on the same
    // canvas would get that dead context, so every rebuild swaps the element.
    expect($page)->toContain('<canvas :key="canvasKey" ref="canvas"')
        ->and($page)->toMatch('/if \(rebuild\) \{\s*resetRun\(resume !== null\);\s*stageRecovering\.value = true;\s*canvasKey\.value \+= 1;\s*\}/')
        // recoveryPolicy decides; the page only carries the decision out.
        ->and($page)->toContain('const outcome = decideRecovery(recoveryState, {')
        ->and($page)->toContain('chromium: browserHints.value.chromium,')
        // A reload is never offered for Chrome's block: only the browser's own ↻ lifts it.
        ->and($page)->toContain("if (id === 'reload') {")
        // Game keeps preventDefault() (Chrome offers no context back without it)
        // and no longer blames Brave for the loss.
        ->and($game)->toMatch('/this\.onContextLostEvent = \(event\) => \{\s*event\.preventDefault\(\);/')
        ->and($game)->not->toContain('brave-browser#57902');
});

it('спасителният вид създава най-лекия контекст и не добавя шейдъри', function () {
    $page = gamePageSource();
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    expect($page)->toContain("const SAFE_GRAPHICS = { adaptive: false, postFx: false, shadows: 'off',")
        ->and($game)->toContain("const rescueContext = this.quality.shadows === 'off';")
        ->and($game)->toContain('antialias: !rescueContext && (this.lowPower || this.quality.postFx === false),')
        ->and($game)->toContain("powerPreference: rescueContext ? 'default' : 'high-performance',")
        // Without MSAA on the context the lightweight AA pass would kick in:
        // tier R must stay free of new shader code (renderTier.js).
        ->and($game)->toMatch("/if \(!this\.lowPower\s*&& this\.quality\.shadows !== 'off'\s*&& this\.renderer\.getContext\(\)\.getContextAttributes\(\)\?\.antialias === false/")
        // Three creates the context itself (cockpit-lighting-selftest pins it).
        ->and($game)->not->toMatch('/context: create\w*Context\(/');
});

it('спасителният вид не свързва програмите на живия кокпит: визьорът и задните светлини', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $raceLife = (string) file_get_contents(resource_path('js/game/raceLife.js'));

    // three's renderer.compile() links every material in the scene graph,
    // hidden meshes included: on tier R the visor overlay (a ShaderMaterial
    // hung under the camera) and the rear-lamp mesh are never built.
    expect($game)->toMatch('/#ensureVisorOverlay\(\) \{\s*if \(this\.visorOverlay !== null \|\| !this\.visor \|\| this\.disposed \|\| isRescueTier\(\{ renderTier: this\.renderTier \}\)\) \{\s*return;/')
        // The only place it is built.
        ->and(substr_count($game, 'createVisorOverlay('))->toBe(1)
        // Built on tier R, the cockpit has no tear-off rig (the free glove's
        // smear shader, the film) and the Game no visor: tier R links exactly
        // the pre-wave programs (checked live on 2026-09-25).
        ->and($game)->toContain('this.rescueBuilt = isRescueTier({ renderTier: this.renderTier });')
        // Step 7 W2.1: the cockpit and the visor come from the cockpit chunk (#attachCockpit).
        // Step 7 W3a D7-7: then the car light's uniforms a lazy cockpit adopts (null when eager).
        ->and($game)->toMatch('/module\.createCockpit\(\{\s*lowPower: this\.lowPower,\s*panelTier: this\.cockpitPanelTier,\s*group: this\.halo,\s*steeringWheel: this\.steeringWheel,\s*\.\.\.\(this\.rescueBuilt \? \{ tearOffFactory: null \} : \{\}\),\s*(?:\/\/[^\n]*\n\s*)*sharedUniforms: this\.carLightUniforms \?\? null,\s*\}\)/')
        ->and($game)->toContain('this.visor = !this.rescueBuilt')
        // Leaving rescue builds it; the tier change's warm-up links it.
        ->and($game)->toMatch('/this\.renderTier = tier;\s*(?:\/\/[^\n]*\n\s*)*void this\.room\?\.syncClouds\(this\);\s*(?:\/\/[^\n]*\n\s*)*if \(this\.trackGroup && setRescueFoliage\(this\.trackGroup, tier\.tier === \'R\'\) > 0\) \{\s*this\.cascadedShadows\?\.invalidate\(\);\s*\}\s*\/\/[^\n]*\n\s*this\.#ensureVisorOverlay\(\);/')
        ->and($raceLife)->toContain('const renderer = isRescueTier(options) ? INERT_LAMPS : createLampRenderer({ scene: options.scene, lowPower });')
        ->and(substr_count($raceLife, 'createLampRenderer('))->toBe(1);
});

it('стъпка 7 W3a D7-7: на външна камера кокпитът идва след „Карай“, а провалът му не губи избраната камера', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $page = gamePageSource();
    $policy = (string) file_get_contents(resource_path('js/game/cockpitLoadPolicy.js'));
    $fallback = (string) file_get_contents(resource_path('js/game/cockpitFallback.js'));

    // The Game (cockpit-load-selftest pins the rules themselves, and runs
    // CKP-2's first draw on Game.js's own code): the record, the one prefetch
    // when idle after „Карай“, the retry under a new URL (the browser keeps a
    // failed import()), the build only when due, the compile against the live
    // scene; then (CKP-2, LD-A31) the first draw, hidden, on a calm frame, in
    // #render before the frame's own draw, into #compileScene's target, the
    // view asked for shown from the next frame, and a request on a timed lap
    // taking the cockpit as it is; the adopted uniforms, the two telemetry
    // fields the page's fallback reads, the onboard choice taken up when a
    // replay ends, and the ERS stand-in before a lazy build.
    expect($game)->toContain('this.cockpitLoad = createCockpitLoad(options.cockpitLoad);')
        ->and($game)->toContain('if (this.cockpitAllowed && cockpitPrefetchDue(this.cockpitLoad)) {')
        ->and($game)->toContain('cockpitRetrySpecifier(String(importCockpitChunk), load.failures)')
        ->and($game)->toContain('import(/* @vite-ignore */ new URL(retry, import.meta.url).href)')
        ->and($game)->toContain('if (!cockpitBuildDue(load, this.#cockpitCalm())) {')
        ->and($game)->toContain('await this.#awaitPrograms(this.#compileScene(this.camera));')
        ->and($game)->toContain('this.cockpitLoad.stage = COCKPIT_COMPILED;')
        ->and($game)->toContain('if (cockpitUploadDue(load, this.#cockpitCalm())) {')
        ->and($game)->toMatch('/#uploadCockpit\(\) \{[^}]*?const target = this\.composerTarget\s*\?\? \(this\.lightweightAa \? new THREE\.WebGLRenderTarget\(1, 1, \{ type: THREE\.HalfFloatType \}\) : null\);\s*const shown = this\.halo\.visible;\s*this\.halo\.visible = true;\s*try \{\s*this\.#updateCockpit\(0\);\s*this\.#updateVisorOverlay\(\);\s*this\.renderer\.setRenderTarget\(target\);\s*this\.renderer\.render\(this\.scene, this\.camera\);\s*\} finally \{\s*this\.halo\.visible = shown;/')
        ->and($game)->toContain('setTimeout(() => this.disposed || this.#showCockpit());')
        ->and($game)->toContain('if (!cockpitWaits(load, this.#cockpitCalm())) {')
        ->and($game)->toContain('return this.renderer.compile(root, this.camera, this.scene);')
        ->and($game)->toContain('sharedUniforms: this.carLightUniforms ?? null,')
        ->and($game)->toContain('cockpit: this.cockpitAllowed,')
        ->and($game)->toContain("cockpitHold: this.cockpitAllowed && this.cockpitLoad.wanted && this.cameraMode !== 'onboard',")
        ->and($game)->toMatch('/this\.halo\.visible = this\.cameraMode === \'onboard\';\s*(?:\/\/[^\n]*\n\s*)*if \(this\.cockpitLoad\.wanted && this\.cameraMode !== \'onboard\'\) \{\s*this\.setCameraMode\(\'onboard\'\);\s*\}\s*for \(const opp of this\.opponents\) \{/')
        ->and($game)->toMatch('/#render\(dt = 0\) \{\s*(?:\/\/[^\n]*\n\s*)*if \(this\.cockpitAllowed\) \{\s*this\.#refreshCockpitOvertake\(\);\s*this\.#advanceCockpitErs\(dt\);\s*\}\s*(?:\/\/[^\n]*\n\s*)*if \(this\.cockpit && this\.cockpitLoad\.stage === COCKPIT_COMPILED\) \{\s*this\.#uploadCockpit\(\);\s*\}\s*if \(this\.cockpit\) \{\s*if \(this\.halo\.visible\) \{/')
        ->and($policy)->toContain('export function cockpitWaits(load, calm) {')
        ->and($policy)->toContain('export function cockpitUploadDue(load, calm) {')
        ->and($policy)->not->toMatch('/^\s*import\s/m')
        ->and($fallback)->not->toMatch('/^\s*import\s/m');

    // The page: the start camera picks the load; a chase that only stands in
    // for onboard (loading, retrying, failed for good) never overwrites the
    // saved camera; a failed cockpit hides its controls for this page only.
    expect($page)->toContain('cockpitLoad: cockpitLoadFor(settings.value.camera),')
        ->and($page)->toContain('const cockpitAllowed = computed(() => cockpitFeature.value && !cockpitFailed.value);')
        ->and($page)->toContain('if (values.cockpit === false && cockpitFeature.value && !cockpitFailed.value) {')
        ->and($page)->toContain('settings.value.camera = syncedCamera(values.cameraMode, settings.value.camera, cockpitHold.value || cockpitFailed.value);')
        ->and($page)->toContain("if (settings.value.camera === 'onboard' && !cockpitFeature.value) {")
        ->and($page)->toContain('instance?.setCameraMode?.(cameraForGame(settings.value.camera, cockpitAllowed.value));')
        ->and($page)->toContain("settings.value.camera === 'onboard' && !cockpitHold.value && !replaying.value");
});

it('кокпитът идва от своя чънк преди загрявката, а без него играта продължава с външната камера', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    $body = function (string $signature) use ($game): string {
        $start = strpos($game, "\n    {$signature} {");
        expect($start)->not->toBeFalse("{$signature} not found");
        $end = strpos($game, "\n    }\n", $start);

        return substr($game, $start, $end - $start);
    };
    $inOrder = function (string $body, string $method, array $steps): void {
        $at = 0;
        foreach ($steps as $step) {
            $next = strpos($body, $step, $at);
            expect($next)->not->toBeFalse("{$method}: {$step} missing or out of order");
            $at = $next + strlen($step);
        }
    };

    // Step 7 W2.1: the camera, the TV director and the grade get the halo
    // group and the wheel pivot at construction; the cockpit builds into
    // them. The warm-up waits for the chunk, so the cockpit's programs link
    // behind the loading screen. A chunk callback that finds constructed
    // unset (the last construction phase sets it, step 7 W5.3) belongs to a
    // construction that failed after the fetch started, and builds nothing.
    expect($game)->toContain("this.halo = new THREE.Group();\n        this.halo.visible = false;\n        this.camera.add(this.halo);")
        ->and($game)->toContain('this.steeringWheel = this.cockpitAllowed ? new THREE.Group() : null;')
        ->and($body('*#phases(options, trackData)'))->toMatch('/\n        this\.#setupComposer\(\);\n(?:        \/\/[^\n]*\n)*        this\.constructed = true;\n        this\.resize\(\);\n/')
        ->and($body('async #warmup()'))->toContain('await this.cockpitReady;');

    // The constructor's steps of before the split, in their order. The
    // coverage mask comes last: #setupComposer ran before there was a
    // cockpit, and without the mask a phone's, desktop Low's or rescue's
    // cockpit draws with zero alpha (see-through, black in photos).
    $inOrder($body('#attachCockpit(module)'), '#attachCockpit', [
        'if (!this.constructed || this.disposed || this.failed) {',
        'this.cockpit = module.createCockpit({',
        'this.cockpit.setLightRig(this.cockpitLightRig);',
        'this.#applyCockpitShading();',
        '? module.createVisor({',
        'this.cockpit.setTearOff(this.visor.output.gesture);',
        'this.#ensureVisorOverlay();',
        'this.visor.setEnabled(this.visorEffects);',
        'this.visor.setTint(this.visorTint);',
        "this.visor.setRain(this.weather === 'wet' ? 1 : 0);",
        'this._gradeView.visor = this.visor?.output ?? null;',
        'this._gradeView.rasterizeWater = module.rasterizeWater;',
        'this.#applyCoverageMask();',
    ]);

    // A chunk that does not load or build ends as a Game without the flag:
    // the chase camera, never a failed game.
    $inOrder($body('#dropCockpit(error)'), '#dropCockpit', [
        'this.cockpitAllowed = false;',
        'if (!this.constructed || this.disposed) {',
        "this.setCameraMode('chase');",
        'this.cockpit = null;',
        'this.steeringWheel = null;',
        'this._gradeView.visor = null;',
        'this._gradeView.rasterizeWater = null;',
        'this.halo.clear();',
    ]);
});

it('реплеят и демото прибират жълтите флагове; T действа само от кокпита на живата кола', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    $body = function (string $signature) use ($game): string {
        $start = strpos($game, "\n    {$signature} {");
        expect($start)->not->toBeFalse("{$signature} not found");
        $end = strpos($game, "\n    }\n", $start);

        return substr($game, $start, $end - $start);
    };

    expect($body('async startReplay()'))->toContain('this.#stowFlagPosts();')
        ->and($body('async startAttract()'))->toContain('this.#stowFlagPosts();')
        // Stowed posts are re-lit by the next live frame (#waveFlagPosts sees a new serial).
        ->and($body('#stowFlagPosts()'))->toContain('this.flagPostSerial = -1;')
        ->and($body('#stowFlagPosts()'))->toContain('post.panel.emissiveIntensity = 0;')
        ->and($body('tearOff()'))->toContain('if (!this.cockpitAllowed || this.disposed || this.replay || this.halo?.visible !== true) {');
});

it('сайтът подгрява чънковете само при позволена връзка и никога на /game', function () {
    // Laravel's waterfall prefetch waits for app.js's event, not for `load`.
    // What it asks for, and that the game's own chunks are not in it, is
    // SitePrefetchTest's.
    $vite = app(Vite::class);
    expect((fn (): ?string => $this->prefetchEvent)->call($vite))->toBe('padok:prefetch')
        ->and((fn (): ?string => $this->prefetchStrategy)->call($vite))->toBe('waterfall');

    $app = (string) file_get_contents(resource_path('js/app.js'));
    expect($app)->toContain("import { prefetchAllowed } from './game/lobbyPrefetch.js';")
        ->and($app)->toMatch("/if \\(!gamePage && prefetchAllowed\\(navigator\\)\\) \\{\\s*window\\.dispatchEvent\\(new Event\\('padok:prefetch'\\)\\);/")
        ->and($app)->toContain("const gamePage = /^\/game(?:\/|$)/.test(window.location.pathname);");

    // With a client build the rendered page carries the gated script.
    if (is_file(public_path('build/manifest.json')) && ! is_file(public_path('hot'))) {
        $html = $this->get('/game')->assertOk()->getContent();

        expect($html)->toContain("window.addEventListener('padok:prefetch'")
            ->and($html)->not->toContain("window.addEventListener('load', () => window.setTimeout(");
    }
});

it('Auto качеството не прекомпилира шейдъри на жива страница (step 7, W1.9)', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    // A stage that relinks (2: no composer, no CSM) is learnt mid-run and
    // applies only where a Game is built, before its renderer, behind the
    // loading screen. A relink on a live page froze Monza for 30-50 s (the
    // audit); one at a restart held the picture for seconds and tripped the
    // frame-stall watchdog (the W1 review). So reset() never touches the
    // stage, and the governor's own step is stage 1, which relinks nothing.
    $memoryAt = strpos($game, 'this.qualityMemory = createQualityMemory({');
    $clampAt = strpos($game, 'clampAdaptiveQuality(this.quality, this.autoQualityStage);');
    $rendererAt = strpos($game, 'this.renderer = new THREE.WebGLRenderer({');
    expect($memoryAt)->toBeInt()
        ->and($clampAt)->toBeGreaterThan($memoryAt)
        ->and($rendererAt)->toBeGreaterThan($clampAt);

    preg_match('/^    reset\(keepRecords = true\) \{\n(.*?)^    \}$/ms', $game, $reset);
    // No stage change of any kind there (v1's #applyLearnedStage() included), and no warm-up.
    expect($reset[1] ?? null)->toBeString()
        ->not->toMatch('/setQuality|autoQuality|Stage\(|#warmup/');

    // A Game built at a learnt stage 2 (tier L, the short 'low' CSM) linked
    // decor's instanced-colour shadow-depth program 8 s after КАРАЙ (the INT
    // review): the warm-up frames now draw one caster per depth variant
    // unculled, and cull it again whatever happens in them.
    preg_match('/^    async #warmup\(\) \{\n(.*?)^    \}$/ms', $game, $warmup);
    expect($warmup[1] ?? null)->toBeString()
        ->toContain('const unculledCasters = this.#unculledShadowCasters();')
        ->toMatch('/\} finally \{\s*for \(const object of unculledCasters\) \{\s*object\.frustumCulled = true;\s*\}/');

    expect($game)->toMatch('/if \(change\.stageChanged\) \{\s*(?:\/\/[^\n]*\s*)*this\.setQuality\(\);\s*\}/')
        ->and($game)->toContain('this.qualityMemory.save(this);')
        // A pinned 30 Hz phone's next run opens from the lock it proved on this scene.
        ->and($game)->toMatch('/resetCadenceForRun\(this\);\s*(?:\/\/[^\n]*\s*)*if \(!this\.resolutionPinned && this\.qualityMemory\.seed\(this\)\) \{/');
});

it('телефонната стълбица и скокът на резолюцията са закачени: бройки и мащаб, една оферта, нищо принудено (step 7, W5.5 и H3)', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $governor = (string) file_get_contents(resource_path('js/game/qualityGovernor.js'));

    // H10: what devices learnt is keyed by a version bumped by hand, not by the build.
    expect($governor)->toMatch('/^export const GOVERNOR_MEMORY_VERSION = \d+;$/m')
        ->and($governor)->not->toContain('import.meta.url')
        // The lab's diagnostic builds edit this line; it ships as null.
        ->and($governor)->toContain("\nexport const GOVERNOR_DIAG_FORCE = null;\n");

    // H3: the scale a desktop proved on the track comes before the first
    // allocation, so a returning one reallocates nothing ...
    $seedAt = strpos($game, 'this.qualityMemory.seedJump(this);');
    expect($seedAt)->toBeInt()
        ->and($seedAt)->toBeLessThan((int) strpos($game, 'this.renderer.setDrawingBufferSize(canvas.clientWidth || 1, canvas.clientHeight || 1, this.baseDpr * this.renderScale);'))
        ->and($game)->not->toContain('this.renderer.setPixelRatio(this.baseDpr);')
        ->and($game)->toMatch('/\} else if \(!this\.lowPower\) \{\s*this\.qualityMemory\.seedJump\(this\);\s*\}/')
        // ... a preset changed before „Карай“ asks for its own ...
        ->and($game)->toMatch('/this\.#ensureVisorOverlay\(\);\s*if \(\(tierChanged \|\| quality\.dpr !== previous\.dpr\) && !this\.started && !this\.lowPower\) \{\s*(?:\/\/[^\n]*\s*)*this\.qualityMemory\.seedJump\(this\);\s*this\.#applyRenderScale\(\);\s*\}\s*(?:\/\/[^\n]*\s*)*const cockpitShadingChanged/')
        // ... and a first visit measures one in the attract demo, before „Карай“.
        ->and($game)->toMatch('/if \(this\.jumpPending\) \{\s*this\.#governResolution\(rawDt\);\s*\}\s*this\.#replayFrame\(dt\);/');

    // W5.5: the ladder runs on the phone tier outside the rescue look; its one
    // offer needs the page's option and defaults to a no-op, as every page handle.
    expect($game)->toContain("options.ladder = this.lowPower && this.renderTier?.tier !== 'R';")
        ->and($game)->toContain('ladder: false, liteOffer: options.liteOffer === true };')
        ->and(substr_count($game, 'this.onLiteOffer = noop;'))->toBe(2)
        ->and($game)->toMatch('/if \(change\.offerLite\) \{\s*this\.#notify\(this\.onLiteOffer\);\s*\}/')
        ->and($game)->toContain('this.visualsV2, this.levers.rivalLodBias);');

    // The levers are counts and castShadow: no quality call, no composer, no warm-up.
    preg_match('/^    #applyLevers\(\) \{\n(.*?)^    \}$/ms', $game, $levers);
    expect($levers[1] ?? null)->toBeString()
        ->toContain('this.particles.setDensity(this.quality.particles, levers.particleDensity);')
        ->toContain('this.skidMarks.setDensity(levers.skidDensity);')
        ->toContain('caster.castShadow = levers.overheadShadow;')
        ->not->toMatch('/setQuality|omposer|#warmup|needsUpdate|material/');

    // A reset of the cadence opens its window at the scale drawn now, or the
    // ladder would stay frozen at the floor until the next start() ...
    expect(substr_count($game, 'Object.assign(this, createCadenceState());'))->toBe(3)
        ->and(preg_match_all('/Object\.assign\(this, createCadenceState\(\)\);(?:(?!\n    \}\n).)*?\n\s+restartCadenceWindow\(this\);/s', $game))->toBe(3);
    // ... and a pinned resolution leaves no lever down while the governor is off.
    preg_match('/^    setResolutionPinned\(pinned\) \{\n(.*?)^    \}$/ms', $game, $pinned);
    expect($pinned[1] ?? null)->toBeString()
        ->toMatch('/setLadderRung\(this, 0\);\s*this\.#applyLevers\(\);/');
});

it('lazy чънкът на играта остава под таваните си (gzip и суров)', function () {
    // Phones download it before the first race (gzip) and parse it (raw).
    // The living-cockpit wave grew it from 407.9 to 495.4 KB gzip and step 6
    // left 123 B of headroom; step 7 W0.1 (the WebGL2 build target and the
    // GLSL indentation strip) took it from 519 874 to 511 689 B gzip and
    // from 1 643 498 to 1 603 364 B raw (19.10.2026; the hashes of the chunks
    // it names move the gzip by a few bytes). Step 7 W2 made room: the
    // cockpit, the TV director and the sound became lazy chunks (W2.1-W2.3),
    // 513 081 → 428 100 B gzip and 1 605 138 → 1 386 971 B raw on the final
    // W2 build (29.10.2026). W2.6 re-based the ceilings on it: gzip that
    // + 12 KB, raw that + 3 %, each rounded up to 100 B.
    // Step 7 W5 (W5-D5): the desktop room left it, 438 115 → 404 519 B gzip
    // (1 296 374 raw) on W5's last landing build. The ceilings are that
    // build + what the plan still gives W6 and W7 (2 444 B; raw 3.3 times
    // that), so the room a phone no longer downloads cannot fill up unseen.
    // Step 7 W6 and W7, one landing build: 407 444 / 1 299 760 B. The
    // floodlit night (nightFlood.js) and the car's lights pass the old gzip
    // ceiling of 407 000: 409 500, less than 1 % over that build.
    // Step 7 W7N: 417 645 / 1 326 149 B with the light nature of phones and
    // the Low desktop (lightNature.js and its 24 lines, the planting in tasks;
    // 8.6 KB, on a phone from the first lap) and the few lines that fetch the
    // desktop's nature, cities and stands. 421 400, again less than 1 % over;
    // the light on the houses' shaded side took it to 421 466: 422 700.
    // `node scripts/game/chunk-size-report.mjs --modules` shows, with the
    // same gzencode-9, which module grew. Skipped without a client build.
    //
    // GAME_BUILD_DIR points the check at another build (a scratch
    // `vite build --outDir …`), so a release can be measured without
    // touching public/build, which may be older than the tree.
    $buildDir = rtrim((string) (getenv('GAME_BUILD_DIR') ?: public_path('build')), '/\\');
    $manifestPath = $buildDir.'/manifest.json';
    if (! is_file($manifestPath)) {
        $this->markTestSkipped("no client build at {$buildDir} (run npx vite build)");
    }
    $manifest = json_decode((string) file_get_contents($manifestPath), true, flags: JSON_THROW_ON_ERROR);
    $page = $manifest['resources/js/Pages/Game/Index.vue'] ?? null;
    expect($page)->not->toBeNull();

    $chunks = array_values(array_filter($page['dynamicImports'] ?? [], fn (string $key): bool => (bool) preg_match('/^_Game-[\w-]+\.js$/', $key)));
    expect($chunks)->toHaveCount(1);

    $file = $buildDir.'/'.$manifest[$chunks[0]]['file'];
    $source = (string) file_get_contents($file);
    $raw = strlen($source);
    $gzip = strlen((string) gzencode($source, 9));

    expect($gzip)->toBeLessThanOrEqual(422_700, "the Game chunk is {$gzip} B gzip (ceiling 422 700)")
        ->and($raw)->toBeLessThanOrEqual(1_338_600, "the Game chunk is {$raw} B raw (ceiling 1 338 600)")
        // The boot module ships no build-time hashes of the atlas.
        ->and($source)->not->toContain('pngSha256')
        // #private members stay native (the WebGL2 build target): esbuild's
        // WeakMap/WeakSet lowering brings this helper message with it, so a
        // build that lowers them again (an override, a plugin) fails here.
        ->and($source)->not->toContain('Cannot add the same private member more than once')
        // Step 7 W1.9: Auto's per-device quality memory lives in this chunk.
        // Since W5 (H10) a version bumped by hand keys it, not the build
        // (GOVERNOR_MEMORY_VERSION), so a deploy keeps what devices learnt.
        ->and($source)->toContain('"padok-game-quality"')
        // A diagnostic build (GOVERNOR_DIAG_FORCE edited) keeps the forced
        // governor's frame count, whatever it forces; a shipped one drops it.
        ->and($source)->not->toContain('diagFrames')
        ->and($source)->not->toContain('h3-steps');

    // Car wave 5: the suspension links, the rival tags and the clip recorder
    // stay chunks of their own; one static import would fold one back in.
    expect($manifest[$chunks[0]]['dynamicImports'] ?? [])
        ->toContain('resources/js/game/carLinks.js', 'resources/js/game/rivalTags.js', 'resources/js/game/clipRecorder.js')
        // Step 5 (U3): the P26 paint finish is its own chunk, loaded with the shadow module.
        ->toContain('resources/js/game/cockpitShadeProbe.js', 'resources/js/game/carFinish.js')
        // Step 7 W1.2: the trackside barriers are their own chunk.
        ->toContain('resources/js/game/trackside.js')
        // Step 7 W2.4 (pulled into W1 for this budget): Monaco's harbour (with
        // three's Water), Suzuka's wheel and, since W2, the Las Vegas Strip's
        // neon load only on those circuits.
        ->toContain('resources/js/game/trackDressing.js')
        // Step 7 W2.1: the cockpit, the visor and its overlay are a chunk of their own.
        ->toContain('resources/js/game/cockpitChunk.js')
        // Step 7 W4 (TVS-GEO): the TV director's sight tags load with the director.
        ->toContain('resources/js/game/sightTags.js')
        // Step 7 W5.2: the composer, the CSM runtime and the photographed sky are the desktop room.
        ->toContain('resources/js/game/roomDesktop.js');
    expect($source)->not->toContain('mirrorSampler')
        // ... and none of the cockpit is left in the Game chunk (the arms' mesh name).
        ->and($source)->not->toContain('cockpit-driver-forearms')
        // ... nor the sight tags' shapes (a structure's tag name).
        ->and($source)->not->toContain('"pit-wall-gantry"')
        // ... nor the grade's programs (their names, postfx.js): they are the desktop room's.
        ->and($source)->not->toContain('PadokGrade');
});

it('стъпка 7 W2.1: чънкът на кокпита и Game с него остават под таваните си', function () {
    // Step 7 W2.1: the cockpit chunk is fetched in the constructor for every
    // player who may open the onboard camera (D7-7 while the flag is
    // admin-only; D7-15 opens it to every player at release), and the Game
    // is ready only once it has landed. So a phone downloads it with the
    // Game chunk before the first race: the split made room in the Game
    // chunk, not in that download. Hence a ceiling of its own, one on the
    // pair (what the Game chunk was before the split), and a floor: cockpit
    // code that slips back into the Game chunk (cockpit-selftest pins the
    // import boundary) takes this chunk under it. Measured on 28.10.2026
    // (B1 + W2.1, a fresh build, PHP gzencode-9): the cockpit chunk 74 715 B
    // gzip / 191 109 raw, the pair 514 301 / 1 605 647. W2.6 re-based them
    // on the final W2 build (29.10.2026): the cockpit chunk 74 717 / 191 110,
    // the pair 502 817 / 1 578 081. Ceilings: the cockpit + 3 KB gzip and
    // + 3 % raw, its floor 70 000 (- 4.7 KB); the pair, which every player
    // downloads before `ready`, by W2.6's rule (+ 12 KB gzip, + 3 % raw), so
    // it binds before the sum of the two others does. Rounded up to 100 B.
    // Step 7 W5 (W5-D5): the pair follows the Game chunk's ceiling, with the
    // room the cockpit chunk has under its own. W7N: moved with it, by as
    // much (the cockpit chunk itself did not change).
    $buildDir = rtrim((string) (getenv('GAME_BUILD_DIR') ?: public_path('build')), '/\\');
    $manifestPath = $buildDir.'/manifest.json';
    if (! is_file($manifestPath)) {
        $this->markTestSkipped("no client build at {$buildDir} (run npx vite build)");
    }
    $manifest = json_decode((string) file_get_contents($manifestPath), true, flags: JSON_THROW_ON_ERROR);
    $games = array_values(array_filter($manifest['resources/js/Pages/Game/Index.vue']['dynamicImports'] ?? [], fn (string $key): bool => (bool) preg_match('/^_Game-[\w-]+\.js$/', $key)));
    expect($games)->toHaveCount(1)
        ->and($manifest[$games[0]]['dynamicImports'] ?? [])->toContain('resources/js/game/cockpitChunk.js');

    $size = function (string $file) use ($buildDir): array {
        $source = (string) file_get_contents($buildDir.'/'.$file);

        return [strlen($source), strlen((string) gzencode($source, 9))];
    };
    [$gameRaw, $gameGzip] = $size($manifest[$games[0]]['file']);
    [$raw, $gzip] = $size($manifest['resources/js/game/cockpitChunk.js']['file']);

    expect($gzip)->toBeLessThanOrEqual(77_800, "the cockpit chunk is {$gzip} B gzip (ceiling 77 800)")
        ->and($raw)->toBeLessThanOrEqual(196_900, "the cockpit chunk is {$raw} B raw (ceiling 196 900)")
        ->and($gzip)->toBeGreaterThanOrEqual(70_000, "the cockpit chunk is {$gzip} B gzip (floor 70 000): is part of the cockpit back in the Game chunk?")
        ->and($gameGzip + $gzip)->toBeLessThanOrEqual(498_800, 'the Game chunk with the cockpit is '.($gameGzip + $gzip).' B gzip (ceiling 498 800)')
        ->and($gameRaw + $raw)->toBeLessThanOrEqual(1_535_500, 'the Game chunk with the cockpit is '.($gameRaw + $raw).' B raw (ceiling 1 535 500)');
});

it('стъпка 7 W2: всеки lazy чънк, който W2 създаде или увеличи, остава под тавана си', function () {
    // Lead call B8 (30.10.2026): the lazy chunks W2 made or grew get ceilings
    // of their own, so a later wave cannot grow them unseen (W4 sound and
    // broadcast, W6 dressing): the sound (fetched every session before
    // КАРАЙ), the TV director (every session, in the warm-up), the race
    // radio's voice, the dressing (awaited before the first frame on Monaco,
    // Suzuka and Las Vegas), the trackside barriers and the engine worklet
    // (an asset fetched at the first КАРАЙ). Measured on the W2 final build
    // (02.11.2026, PHP gzencode-9) plus 3 % (gzip and raw; W2.6 gave the Game
    // chunk + 12 KB gzip, about 2.8 %, and + 3 % raw), rounded up to 100 B.
    // The trackside barriers' W1 budget was 6 000 B gzip on paper; moving
    // the W1 byte reserves (wall joints, sausage kerbs) into that chunk
    // re-bases its ceiling here. chunk-size-report.mjs reads this table.
    $buildDir = rtrim((string) (getenv('GAME_BUILD_DIR') ?: public_path('build')), '/\\');
    $manifestPath = $buildDir.'/manifest.json';
    if (! is_file($manifestPath)) {
        $this->markTestSkipped("no client build at {$buildDir} (run npx vite build)");
    }
    $manifest = json_decode((string) file_get_contents($manifestPath), true, flags: JSON_THROW_ON_ERROR);
    $games = array_values(array_filter($manifest['resources/js/Pages/Game/Index.vue']['dynamicImports'] ?? [], fn (string $key): bool => (bool) preg_match('/^_Game-[\w-]+\.js$/', $key)));
    expect($games)->toHaveCount(1);
    $game = $manifest[$games[0]];

    // manifest key => [gzip, raw]. Step 7 W4 (W4-D4; LD-A113 §3.1; LD-A114 §3
    // item 2): sound, tvDirector, radioVoice and engineWorklet sit on W4's
    // package lines; trackDressing and trackside keep their rows (trackside
    // re-based in W3a, STR: no armco on Suzuka's upper road over the crossover
    // deck). The new lazy chunks take their measure on W4's landing build plus
    // 3 %, rounded up to the byte (LD-A22.3): clipRecorder (W4.8) 1 980 /
    // 3 813 B, sightTags (the TV director's sight tags) 1 882 / 3 516 B.
    // Step 7 W5.2: the desktop room, which phones never fetch, by the same
    // rule on W5's landing build: 39 240 / 128 389 B.
    // Step 7 W7: the car's desktop finish with its lazy parts (the driver seen
    // from outside, the night picture), and the rain that raceLife loads, by
    // the same rule on the joint build of W6 and W7: carFinish 8 010 / 19 385,
    // carDriver 1 472 / 2 718, nightCarEnv 948 / 1 782,
    // raceLife 20 205 / 51 038, fallingRain 1 984 / 3 397 B.
    // Step 7 W6 (W6-D4), the same build: the roadside scenery, the near ground
    // and the sausage kerbs ride in trackside 17 891 / 36 815;
    // Monaco's harbour mirrors only where it can be seen: trackDressing
    // 8 958 / 21 383 B.
    // Step 7 W7: the television's cameras on the car, tvDirector 10 974 / 26 973 B.
    $lazyCeilings = [
        'resources/js/game/sound.js' => [11_600, 29_150],
        'resources/js/game/tvDirector.js' => [11_304, 27_783],
        'resources/js/game/radioVoice.js' => [1_238, 2_560],
        // Step 7 W7N: with the two night marks (nightMarks.js), 10 180 / 24 145 B.
        'resources/js/game/trackDressing.js' => [10_490, 24_870],
        'resources/js/game/trackside.js' => [19_000, 39_100],
        'resources/js/game/engineWorklet.js' => [6_678, 17_840],
        // On the build of E-4's fix round, by the same rule: 2 116 / 4 076 B.
        'resources/js/game/clipRecorder.js' => [2_180, 4_199],
        'resources/js/game/sightTags.js' => [1_939, 3_622],
        // W7N: with the television's shutter (tvShutter.js), 41 822 / 135 192 B.
        'resources/js/game/roomDesktop.js' => [43_080, 139_250],
        'resources/js/game/carFinish.js' => [8_251, 19_967],
        'resources/js/game/carDriver.js' => [1_517, 2_800],
        'resources/js/game/nightCarEnv.js' => [977, 1_836],
        'resources/js/game/raceLife.js' => [20_812, 52_570],
        'resources/js/game/fallingRain.js' => [2_044, 3_499],
        // Step 7 W7N: the real nature of a desktop's High and Ultra (its session, one chunk a pack of plants, the people from
        // pictures, the clouds with volume), by the same rule on its own build; phones and lighter tiers fetch none of it.
        // A pack's chunk is data only: its ceiling is the longer of the artists' two states of the lines + 3 %.
        // The session with Medium's lighter form of a pack: 21 443 / 51 448 B.
        'resources/js/game/natureSession.js' => [22_090, 53_000],
        'resources/js/game/nature/wood.js' => [2_180, 6_000],
        'resources/js/game/nature/broad.js' => [3_300, 12_760],
        'resources/js/game/nature/palm.js' => [3_070, 12_010],
        'resources/js/game/nature/dry.js' => [2_160, 7_020],
        'resources/js/game/nature/sand.js' => [1_520, 4_310],
        'resources/js/game/realPeople.js' => [6_545, 13_487],
        'resources/js/game/skyClouds.js' => [9_231, 22_002],
        // The same tiers' streets of single houses (six cities), grandstands with seats and people, pits: + 3 % on the first build.
        'resources/js/game/realCity.js' => [31_020, 79_900],
        'resources/js/game/realStands.js' => [7_120, 15_600],
        'resources/js/game/realPits.js' => [9_480, 21_650],
    ];
    // The Game chunk's lazy parts, and theirs (carFinish and raceLife load chunks of their own).
    $lazyParts = $game['dynamicImports'] ?? [];
    foreach ($game['dynamicImports'] ?? [] as $part) {
        $lazyParts = [...$lazyParts, ...($manifest[$part]['dynamicImports'] ?? [])];
    }
    foreach ($lazyCeilings as $key => [$gzipCeiling, $rawCeiling]) {
        $file = $manifest[$key]['file'] ?? null;
        expect($file)->not->toBeNull("{$key} is not in the manifest");
        // A chunk the Game chunk or a lazy part of it imports lazily, or (the worklet) an asset of it.
        expect(in_array($key, $lazyParts, true) || in_array($file, $game['assets'] ?? [], true))
            ->toBeTrue("{$key} is no lazy part of the Game chunk");
        $source = (string) file_get_contents($buildDir.'/'.$file);
        $raw = strlen($source);
        $gzip = strlen((string) gzencode($source, 9));
        expect($gzip)->toBeLessThanOrEqual($gzipCeiling, "the lazy chunk {$key} is {$gzip} B gzip (ceiling {$gzipCeiling})")
            ->and($raw)->toBeLessThanOrEqual($rawCeiling, "the lazy chunk {$key} is {$raw} B raw (ceiling {$rawCeiling})");
    }
});

it('стъпка 7 W5.2: десктоп стаята е свой чънк, а телефонът не иска нито един файл повече', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $static = (string) file_get_contents(resource_path('js/game/roomStatic.js'));

    // The composer and its passes, the CSM runtime, the lightweight AA and the
    // photographed sky (roomDesktop.js) are off the phone's download. One
    // static import would fold them back into the Game chunk; the rest of the
    // boundary, the fallback to tier L and the moved code are
    // room-split-selftest's.
    expect($game)->not->toMatch('/^import[^;]*from \'\.\/(?:postfx|csm|lightweightAa|roomDesktop)\.js\';/m')
        ->and($game)->not->toMatch('/^import[^;]*from \'three\/addons\/(?:postprocessing|csm|loaders\/HDRLoader)/m')
        ->and($static)->toContain("import('./roomDesktop.js')")
        // The page awaits it before `new Game`: the constructor decides the
        // context's MSAA, the shadows and the composer.
        ->and($game)->toContain('export const roomReady = startRoomDesktop({ lowPower: isLowPowerDevice() });');

    // With a client build (GAME_BUILD_DIR as for the chunk ceilings).
    $buildDir = rtrim((string) (getenv('GAME_BUILD_DIR') ?: public_path('build')), '/\\');
    if (! is_file($buildDir.'/manifest.json')) {
        return;
    }
    $manifest = json_decode((string) file_get_contents($buildDir.'/manifest.json'), true, flags: JSON_THROW_ON_ERROR);
    $games = array_values(array_filter($manifest['resources/js/Pages/Game/Index.vue']['dynamicImports'] ?? [], fn (string $key): bool => (bool) preg_match('/^_Game-[\w-]+\.js$/', $key)));
    expect($games)->toHaveCount(1);

    // The Game's other chunks import only what a phone's page already holds:
    // three's Pass and the visor's dirt, which the room shares with the
    // cockpit's chunks, stay in the Game chunk (roomStatic.js anchors them).
    $foreign = function (string $chunk) use ($manifest, $games): array {
        return array_values(array_filter(
            $manifest["resources/js/game/{$chunk}.js"]['imports'] ?? [],
            fn (string $key): bool => $key !== $games[0] && $key !== 'resources/js/app.js' && ! str_starts_with($key, '_game-'),
        ));
    };
    foreach (['cockpitChunk', 'cockpitShadeProbe', 'carFinish', 'raceLife', 'carLinks', 'rivalTags', 'trackside', 'trackDressing', 'roomDesktop'] as $chunk) {
        expect($foreign($chunk))->toBe([], "{$chunk} imports a chunk of its own: one more request before `ready`");
    }
    expect(array_values(preg_grep('/^_(?:Pass|ShaderPass|EffectComposer|visorDirt|roomDesktop)-/', array_keys($manifest))))->toBe([])
        // Ultra's GTAO shares three's EffectComposer with the room, so the room fetches it.
        ->and($manifest[$games[0]]['dynamicImports'] ?? [])->not->toContain('resources/js/game/ultraPostfx.js')
        ->and($manifest['resources/js/game/roomDesktop.js']['dynamicImports'] ?? [])->toBe(['resources/js/game/ultraPostfx.js', 'resources/js/game/skyClouds.js']);
});

it('стъпка 7 W6: пейзажът край пистата пътува в чънка на мантинелите, без собствена заявка', function () {
    // W6-D4: every circuit fetches trackside.js before the first frame. A module
    // that two lazy chunks import becomes a third file, one more request on a phone.
    $trackside = (string) file_get_contents(resource_path('js/game/trackside.js'));
    $dressing = (string) file_get_contents(resource_path('js/game/trackDressing.js'));
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    expect($trackside)->toMatch('/^import \{[^}]*\battachSceneryTasks\b[^}]*\} from \'\.\/scenery\.js\';$/m')
        ->and($trackside)->toMatch('/^import \{ addSausageKerbs \} from \'\.\/sausageKerbs\.js\';$/m')
        ->and($dressing)->not->toMatch('/(from |import\()\'\.\/(?:scenery|nearGround|sausageKerbs)\.js\'/')
        ->and($game)->not->toMatch('/(from |import\()\'\.\/(?:scenery|nearGround|sausageKerbs)\.js\'/')
        // The rows come from the raw block of the track file: track.js copies known fields only.
        ->and($game)->toContain('this.lowPower || this.rescueBuilt, nature?.landmarks ?? this.landmarks, nature?.plants);');

    $buildDir = rtrim((string) (getenv('GAME_BUILD_DIR') ?: public_path('build')), '/\\');
    $manifestPath = $buildDir.'/manifest.json';
    if (! is_file($manifestPath)) {
        $this->markTestSkipped("no client build at {$buildDir} (run npx vite build)");
    }
    $manifest = json_decode((string) file_get_contents($manifestPath), true, flags: JSON_THROW_ON_ERROR);
    expect(array_values(array_filter(array_keys($manifest), fn (string $key): bool => preg_match('/scenery|nearGround|sausageKerbs/', $key) === 1)))
        ->toBe([], 'the roadside scenery became a file of its own');
});

it('стъпка 7 W2: неонът на Стрип-а е в чънка на декора и се закача само на Лас Вегас', function () {
    $circuits = (string) file_get_contents(resource_path('js/game/circuits.js'));
    $dressing = (string) file_get_contents(resource_path('js/game/trackDressing.js'));
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    // D7-8c: the landmark that makes Game.js fetch trackDressing.js on Las Vegas (lap metres, Sands to Harmon).
    expect($circuits)->toContain("landmark: { type: 'neon', from: 3020, to: 5060 },")
        ->and(substr_count($circuits, "type: 'neon'"))->toBe(1)
        // D-W2-NEON: generic signs, no names: the atlas draws no lettering at all.
        ->and($dressing)->not->toContain('fillText')
        ->and($dressing)->not->toContain('strokeText')
        ->and($dressing)->toContain("} else if (type === 'neon') {")
        // The dressing stays out of the Game chunk (the ceiling test pins it as a dynamic import).
        ->and($game)->not->toMatch('/^import[^;]*trackDressing/m')
        ->and($game)->toMatch("/this\\.dressingReady = this\\.circuit\\.landmark\\s*\\? import\\('\\.\\/trackDressing\\.js'\\)/");
});

it('стъпка 7 W2: кербовете остават както в B1 — близкият предпазител излезе от W2', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $surface = (string) file_get_contents(resource_path('js/game/surfaceShader.js'));

    // Lead call B2 (D-W2-KERB-OUT, 30.10.2026): the near-field kerb guard
    // left W2. It made Spa's Les Combes kerb flash longer on desktop chase
    // (a fade edge sweeping a kerb seen along its length) and its edge read
    // as a pink band; every kerb flash source goes to RB-FLASH (W3) with the
    // near-camera guard for foliage and fences. The kerb path is B1's again:
    // no extra uniform, no extra GLSL on any tier, no per-frame feed.
    expect($game)->not->toContain('feedKerbGuard')
        ->and($game)->not->toContain('setKerbGuard')
        ->and($surface)->not->toContain('KERB_NEAR')
        ->and($surface)->not->toContain('uKerbNear');
});

it('клиентският JS е за браузърите с WebGL2, а CSS-ът остава за Safari 14', function () {
    // Vite's default target (Safari 14, Chrome 87) rewrites every #private
    // member into WeakMap/WeakSet helpers: ~6.8 KB gzip of the Game chunk.
    // Safari 15 is the first Safari with WebGL2, so the game never ran below
    // it (the ceiling test checks the chunk has no such helper). The CSS keeps
    // the old floor: Safari 14.0 has no `inset`, and the content pages are not
    // WebGL2-only. The SSR bundle keeps Vite's Node default.
    $config = (string) file_get_contents(base_path('vite.config.js'));

    expect($config)->toContain("const CLIENT_BUILD_TARGET = ['es2022', 'chrome94', 'edge94', 'firefox93', 'safari15'];")
        ->and($config)->toContain("const CLIENT_CSS_TARGET = ['chrome87', 'edge88', 'firefox78', 'safari14'];")
        ->and($config)->toContain('target: CLIENT_BUILD_TARGET,')
        ->and($config)->toContain('cssTarget: CLIENT_CSS_TARGET,');

    // With a client build (GAME_BUILD_DIR as for the chunk ceilings): no
    // stylesheet declares the `inset` shorthand, which the Safari 14 floor
    // expands (`inset-0` is every overlay, the dropdowns' click-outside layer).
    $buildDir = rtrim((string) (getenv('GAME_BUILD_DIR') ?: public_path('build')), '/\\');
    if (is_file($buildDir.'/manifest.json')) {
        $stylesheets = glob($buildDir.'/assets/*.css') ?: [];
        expect($stylesheets)->not->toBeEmpty();

        foreach ($stylesheets as $stylesheet) {
            expect((string) file_get_contents($stylesheet))->not->toMatch('/(?<![\w-])inset\s*:/', basename($stylesheet).' declares the inset shorthand');
        }
    }
});

it('стъпка 6: демото чака загрявката, мокрото платно отразява видимото небе, R пази стария мокър път, ТВ постовете виждат пистата', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $mesh = (string) file_get_contents(resource_path('js/game/mesh.js'));

    // The official ghost lands mid-load: a hidden demo frame then linked every
    // unlinked program synchronously (~24 s to КАРАЙ on a first desktop visit).
    // The demo waits for the warm-up; the page starts it after `ready`.
    expect($game)->toContain('this.warmedUp = true;')
        ->and($game)->toContain('if (this.lowPower || this.attractId !== null || this.running || this.disposed || !this.warmedUp) {')
        ->and(gamePageSource())->toContain('instance.startAttract();');

    // The wet film mirrors the sky drawn (trackWear wetEnvFactor, inline: no boxed
    // double per frame), and no sky in a bore: the excess fades with the followed
    // car's eased tunnel state (step 6 r2: a silver wet tunnel road on phones); the
    // rescue tier has no film and keeps the pre-wave environment.
    expect($game)->toContain('this.surfaceLighting.wetEnv = snap.night || !(snap.wet > 0)')
        ->and($game)->toContain(': 1 + (snap.backgroundIntensity / snap.envIntensity - 1) * Math.min(snap.wet, 1) * (1 - this.cockpitTunnel);')
        ->and($game)->toContain("this.scene.environmentIntensity = snap.night || this.renderTier?.tier !== 'R' ? snap.envIntensity : ENV_INTENSITY.day;");

    // The TV director's line of sight reads the track's scene; the buildings carry their rings and, since step 7 W6,
    // their roofs as they are drawn. The storeys come from the raw block of the track file: track.js copies known lists only.
    expect($game)->toContain('obstacles: this.trackGroup,')
        ->toContain('this.landmarks = trackData.landmarks;')
        ->toContain('landmarks: this.landmarks,')
        ->and($mesh)->toContain('mesh.userData.sight = { rings: own, height: baseHeight, tops };')
        ->and((string) file_get_contents(resource_path('js/game/tvDirector.js')))->toContain('entry.top = tops?.[r] ?? entry.top;');
});

it('финишът на боята и осветеният тунел са зад visualsV2, никога на R', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    // Step 5 (U3): carFinish.js loads with the U2 shadow module (same gate:
    // desktop, or a phone with the flag; never the rescue tier) and is never
    // a static import (the Game chunk's 520 000 B ceiling).
    expect($game)->toContain("Promise.all([import('./cockpitShadeProbe.js'), import('./carFinish.js'), this.cockpitReady])")
        ->and($game)->not->toContain("from './carFinish.js'")
        ->and($game)->toContain('return this.finishModule.syncPlayerFinish(this, !rescue && this.visualsV2) || lightChanged;')
        ->and($game)->toContain('this.finishModule?.stepPlayerFinish(this);')
        ->and($game)->toContain('this.finishModule?.syncRivalPaints(this);')
        // The module's apply never rejects ready (a bad GLB's procedural car included).
        ->and($game)->toContain("console.warn('Shadow module failed to apply; continuing without the rest of it.', error);")
        // D5: one switch for every tunnel consumer, behind the flag, never on R;
        // the rivals' car light only while the tunnel is lit (an identity before),
        // and it reads their sim (lastProgress), never writes it.
        ->and($game)->toContain("this.tunnelLit = on === true && this.visualsV2 && this.renderTier?.tier !== 'R';")
        ->and($game)->toContain('this.#applyTunnelLit(TUNNEL_LIT_WANTED);')
        ->and($game)->toContain('if (this.tunnelLit && paints.length > 0) {')
        ->and($game)->toContain('this.shadowModule.updateCarLightFrame(opp.carLight, false, this.carLightFrame, opp.sim);')
        // A stand-in rival's paint and tyre lists name its drawn clones (the patches go through them).
        ->and($game)->toContain('rig.paintMaterials = rig.paintMaterials.map((material) => cloned.get(material) ?? material);')
        ->and($game)->toContain('rig.wheelMaterials = rig.wheelMaterials.map((material) => cloned.get(material) ?? material);')
        // D8: the helmet's retuned shade only with the flag.
        ->and($game)->toContain('penumbraDeg: this.visualsV2 ? HELMET_APERTURE.penumbraDegV2 : HELMET_APERTURE.penumbraDeg,');
});

it('чънкът на страницата /game остава под тавана си (gzip и суров)', function () {
    // The page chunk is on the critical path of „Lobby visible“ for every
    // visit, and production serves it uncompressed until the nginx snippet
    // (docs/nginx-padok-assets.conf) is in: both sizes count. 01.10.2026:
    // 237 837 B raw / 71 061 B gzip, after the result-only components
    // (LapAnalysis, GameFeedbackForm) moved to their own chunks.
    // GAME_BUILD_DIR as for the Game chunk; skipped without a client build.
    // Step 7 W5 (W5-D6): the season lobby, the HUD's cells, the bar, the
    // rebuild and the hotlap took it from 68 365 to 71 918 B gzip (217 768
    // raw) on W5's landing build. The ceilings, 80 000 / 265 000 until then,
    // are that build + 3 %, rounded up to the byte (LD-A22.3). W6 and W7 (the
    // one share entry, the tabs, the comma, the signals beside the road) left
    // it at 71 945 B (217 905 raw); the same rule. The release of 30.12.2026
    // (the nature's early files, the lock's notice, a lap that waits for the
    // network, the longer credits) is 74 381 B (224 037 raw) with the
    // packages of origin/main; the same rule again.
    $buildDir = rtrim((string) (getenv('GAME_BUILD_DIR') ?: public_path('build')), '/\\');
    $manifestPath = $buildDir.'/manifest.json';
    if (! is_file($manifestPath)) {
        $this->markTestSkipped("no client build at {$buildDir} (run npx vite build)");
    }
    $manifest = json_decode((string) file_get_contents($manifestPath), true, flags: JSON_THROW_ON_ERROR);
    $page = $manifest['resources/js/Pages/Game/Index.vue'] ?? null;
    expect($page)->not->toBeNull();

    $source = (string) file_get_contents($buildDir.'/'.$page['file']);
    $raw = strlen($source);
    $gzip = strlen((string) gzencode($source, 9));

    expect($gzip)->toBeLessThanOrEqual(76_613, "the /game page chunk is {$gzip} B gzip (ceiling 76 613)")
        ->and($raw)->toBeLessThanOrEqual(230_759, "the /game page chunk is {$raw} B raw (ceiling 230 759)");

    // Step 7 W6: the circuits' looks are the page's too (the lobby reads them): 4 887 / 23 290 B + 3 %.
    // W7N: a word a circuit for its nature, its city and its stands, 5 474 / 25 135 B; the same rule.
    $looks = array_values(array_filter($page['imports'] ?? [], fn (string $key): bool => str_starts_with($key, '_game-circuits-')));
    expect($looks)->toHaveCount(1);
    $source = (string) file_get_contents($buildDir.'/'.$manifest[$looks[0]]['file']);
    $raw = strlen($source);
    $gzip = strlen((string) gzencode($source, 9));
    expect($gzip)->toBeLessThanOrEqual(5_640, "the circuits' chunk is {$gzip} B gzip (ceiling 5 640)")
        ->and($raw)->toBeLessThanOrEqual(25_890, "the circuits' chunk is {$raw} B raw (ceiling 25 890)");

    // What only a result needs loads with the result.
    $index = gamePageSource();
    expect($index)->toContain("const LapAnalysis = defineAsyncComponent(() => import('@/Pages/Game/LapAnalysis.vue'));")
        ->and($index)->toContain("const GameFeedbackForm = defineAsyncComponent(() => import('@/Components/Game/GameFeedbackForm.vue'));")
        ->and($index)->not->toContain('import LapAnalysis from')
        ->and($index)->not->toContain('import GameFeedbackForm from');
});

it('отказът се докладва и за гости, а влезлият получава error събитие с контекста', function () {
    $page = gamePageSource();

    expect($page)->toMatch('/const reportFailure = \(fields\) => \{.*?void failureBeacon\.report\(report\);\s*return report;\s*\};/s')
        ->and(substr_count($page, 'failureBeacon.report('))->toBe(1)
        ->and($page)->toContain('const loss = reportFailure({')
        ->and($page)->toContain("sessionTracker.end('error', sessionErrorData(copy, outcome.decision.recovery, context));")
        ->and($page)->toContain('...sessionDeviceContext({ brave: browserHints.value.brave }), ...sessionHardwareContext(),')
        // The page reads the tier name from Game: importing renderTier.js here
        // would share a module with the lazy Game chunk.
        ->and($page)->not->toContain("from '@/game/renderTier.js'")
        ->and($page)->toContain('renderTier: instance?.renderTierName ??');
});

it('мокрият вид стига до болида на играча и до съперниците', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    expect($game)->toMatch('/setWeather\(mode\) \{.*?this\.carRig\?\.setWet\(carWet\);\s*for \(const opp of this\.opponents \?\? \[\]\) \{\s*opp\.rig\?\.setWet\?\.\(carWet\);/s')
        // Rivals built after a switch to wet start wet. Step 7 W1.8: a phone
        // rival gets its contact blob after the stand-in's geometry sharing
        // (that loop would dispose the shared blob geometry).
        ->and($game)->toMatch("/rig\.setWet\(this\.weather === 'wet' \? 1 : 0\);\s*addRivalBlob\?\.\(rig\);\s*this\.scene\.add\(rig\.root\);/")
        ->and($game)->toContain('const addRivalBlob = this.lowPower ? rivalBlobs(this.atmosphere?.night === true) : null;');
});

it('самотестовете на отказите и на болида са в test:game', function () {
    $scripts = json_decode((string) file_get_contents(base_path('package.json')), true, flags: JSON_THROW_ON_ERROR)['scripts'];

    // Car wave 4: the P26 contract (the packed GLB and both generated
    // modules in step) and the rival tags run with the rest.
    foreach ([
        'failure-copy-selftest.mjs',
        'recovery-policy-selftest.mjs',
        'own-car-selftest.mjs --no-gpu',
        'car-rig-selftest.mjs --no-gpu',
        'car-contract-selftest.mjs',
        'sync-car-contract.mjs --check',
        'rival-tags-selftest.mjs',
        'paint-finish-selftest.mjs --no-gpu',
    ] as $selftest) {
        expect($scripts['test:game'])->toContain("node scripts/game/{$selftest}");
    }
    foreach (['own-car-selftest.mjs --gpu', 'car-rig-selftest.mjs --gpu', 'paint-finish-selftest.mjs --gpu'] as $selftest) {
        expect($scripts['test:game:gpu'])->toContain("node scripts/game/{$selftest}");
    }
});

it('болидът е Падок P26 — car.glb го няма', function () {
    $carModel = (string) file_get_contents(resource_path('js/game/carModel.js'));
    $boot = (string) file_get_contents(resource_path('js/game/carBoot.generated.js'));
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $glb = public_path('game-models/padok-car.glb');

    // The unlicensed model is gone from the folder; ours is there.
    expect(file_exists(public_path('game-models/car.glb')))->toBeFalse()
        ->and(is_file($glb))->toBeTrue();

    // One URL source: the generated boot module, whose ?v= is the GLB's own
    // content hash (sync-car-contract.mjs writes both; --check guards it).
    preg_match('~"url":\s*"(/game-models/padok-car\.glb\?v=([0-9a-f]{8}))"~', $boot, $url);

    expect($carModel)->toContain("import { PADOK_CAR_BOOT } from './carBoot.generated.js';")
        ->and($carModel)->toMatch('/\nexport const MODEL_URL = PADOK_CAR_BOOT\.url;\n/')
        ->and($url[1] ?? null)->toMatch('~^/game-models/padok-car\.glb\?v=[0-9a-f]{8}$~')
        ->and($url[2] ?? null)->toBe(substr((string) hash_file('sha256', $glb), 0, 8));

    // The 28 KB contract module is for Node tools only: imported by no
    // runtime file, the page's or the Game chunk's (its chunk ceiling).
    $files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator(resource_path('js'), FilesystemIterator::SKIP_DOTS));
    $scanned = 0;
    foreach ($files as $file) {
        if (! in_array($file->getExtension(), ['js', 'vue'], true)) {
            continue;
        }
        $scanned++;
        $source = (string) file_get_contents($file->getPathname());

        expect(preg_match("~(?:\\bfrom\\s*|\\bimport\\s*\\(\\s*|^\\s*import\\s*)['\"][^'\"]*carContract\\.generated(?:\\.js)?['\"]~m", $source))
            ->toBe(0, "{$file->getFilename()} imports carContract.generated.js");
    }

    // No car.glb code path left in Game.js (car wave 4 legacy list);
    // padok-car.glb may be named.
    expect($scanned)->toBeGreaterThan(50)
        ->and($game)->not->toMatch('/(?<!padok-)car\.glb/')
        ->and($game)->not->toContain('setPaintBackFaces')
        ->and($game)->not->toContain('rivalBackFacesFor');
});

it('болидът тръгва след чънка: буферът от страницата, резервното зареждане и кешът на асфалта', function () {
    $carModel = (string) file_get_contents(resource_path('js/game/carModel.js'));
    $asphalt = (string) file_get_contents(resource_path('js/game/asphaltTexture.js'));
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $scripts = json_decode((string) file_get_contents(base_path('package.json')), true, flags: JSON_THROW_ON_ERROR)['scripts'];

    // W5.7: the page's buffer is parsed first; a failed or bad one falls back to the loader's own
    // request, whose failure stays 'load' (the car_model_fallback beacon).
    expect($carModel)->toContain('bufferPromise')
        ->and($carModel)->toMatch('/loader\.load\(\s*MODEL_URL,/')
        ->and($carModel)->toContain("lastFailure = 'load';")
        ->and($game)->toContain('loadCarTemplate({ bufferPromise: options.carBuffer ?? null })')
        // It is the first template call: a buffer that comes while a load is in flight is ignored,
        // so attachCarModel's own loadCarTemplate has to join this one.
        ->and($game)->toMatch('/loadCarTemplate\(\{ bufferPromise: options\.carBuffer \?\? null \}\)[\s\S]*?\battachCarModel\(/')
        ->and($game)->not->toContain('this.carBuffer');

    // W5.3: the asphalt pixels are built once per page; the textures stay per game.
    expect($asphalt)->toContain('export function getAsphaltCanvases(');

    foreach (['asphalt-cache-selftest.mjs', 'car-glb-selftest.mjs'] as $selftest) {
        expect($scripts['test:game'])->toContain("node scripts/game/{$selftest}");
    }
});

it('болидът от вълна 5: лениви чънкове и 2026 функции', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $car = (string) file_get_contents(resource_path('js/game/car.js'));
    $tvDirector = (string) file_get_contents(resource_path('js/game/tvDirector.js'));
    $scripts = json_decode((string) file_get_contents(base_path('package.json')), true, flags: JSON_THROW_ON_ERROR)['scripts'];

    // The Game chunk's budget: the suspension links, the rival tags and the
    // replay clip recorder are lazy chunks; the warm-up waits for the links'
    // program, and the bots' codes are a literal (rival-tags-selftest checks
    // them: from the surname, never a number word), so nothing pulls
    // rivalTags.js back in.
    expect($game)->toContain("import('./carLinks.js')")
        ->and($game)->toContain("import('./rivalTags.js')")
        ->and($game)->toContain("import('./clipRecorder.js')")
        ->and($game)->toContain('await this.carLinksReady;')
        ->and($game)->toContain('const BOT_CODES = [')
        ->and($game)->not->toContain("from './rivalTags.js'")
        ->and($game)->not->toContain("from './carLinks.js'")
        ->and($game)->not->toContain('createCarLinks,')
        ->and($game)->not->toContain('captureReplayClip')
        ->and($car)->not->toContain("from './carLinks.js'")
        ->and($tvDirector)->not->toContain('recordClip');

    // Active aero is presentation: every replay, demo, reset and grid
    // starts the cars in Corner Mode.
    expect($game)->toContain('resetCarAero(this.carRig);')
        ->and($game)->toContain('resetCarAero(opp.rig);');

    // Car-mounted TV shots: off under reduced motion, „Без мигащи
    // ефекти“ and beside a street fence (tv-director-selftest); a camera that
    // rides the car is not a static trackside one (the road travels, no
    // radial streaks, the tunnel shades the lens).
    expect($game)->toContain('this.tvDirector?.setCarShots(!this.reducedMotion && this.flickerSafeSetting !== true && !wire);')
        ->and($game)->toContain('&& !this.tvDirector.onCar && this.tvDirector.shot?.follow !== true ? 0 : Math.abs(speed)')
        ->and($game)->toContain('director.onCar ? 0 : clamp01(')
        // Step 7 W5.2: the lens is fed in the desktop room.
        ->and((string) file_get_contents(resource_path('js/game/roomDesktop.js')))->toContain('tv && !game.tvDirector.onCar ? 1 :');

    // The mirror glass reflects the open-sky environment map: until D5's
    // tunnel light it dims with the tunnel instead of glowing in Monaco's;
    // phones at MIRROR.phoneEnv and desktop at MIRROR.desktopEnv (a sky's
    // horizon band read as pale cards), and the rain's environment factor
    // (carFinish's weather adapter) scales it like the paint. Written only
    // when it changes (a boxed field allocates on every write).
    expect($game)->toContain("import { MIRROR } from './carPaint.js';")
        ->and($game)->toContain('const glassEnv = MIRROR.envIntensity * (this.lowPower ? MIRROR.phoneEnv : MIRROR.desktopEnv) * this.carWeatherEnv * (1 - this.cockpitTunnel);')
        ->and($game)->toContain('if (glass.envMapIntensity !== glassEnv) {');

    expect($scripts['test:game'])->toContain('node scripts/game/car-aero-selftest.mjs --no-gpu')
        ->and($scripts['test:game'])->toContain('node scripts/game/tv-director-selftest.mjs')
        ->and($scripts['test:game:gpu'])->toContain('node scripts/game/car-aero-selftest.mjs --gpu');
});

it('стъпка 7 W2.2: ТВ режисьорът е отделен чънк, а Game държи инертен заместител', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $page = gamePageSource();

    // One static import would fold the director back into the Game chunk.
    expect($game)->not->toContain("from './tvDirector.js'")
        ->and($game)->toContain('this.tvDirectorLoad ??= Promise.all([')
        ->and($game)->toContain("import('./tvDirector.js').then(({ createTvDirector }) => createTvDirector),")
        // Step 7 W4.4: the sight tags are a chunk of their own, built before the director, and optional.
        ->and($game)->not->toContain("from './sightTags.js'")
        ->and($game)->toMatch('/import\(\x27\.\/sightTags\.js\x27\)\.then\(\(\{ addSightTags \}\) => \{\s*if \(!this\.disposed\) \{\s*addSightTags\(this\.trackGroup, this\.track, this\.circuit\);\s*\}\s*\}\)\.catch\(/')
        // Until it lands, an inert stand-in that every per-frame reader can use
        // (tv-director-selftest: a director reads the same before its first start).
        ->and($game)->toMatch("/const TV_DIRECTOR_STANDIN = Object\.freeze\(\{\s*active: false,\s*onCar: false,\s*cutSerial: 0,\s*car: null,\s*cameraMode: \(\) => 'tv',\s*start: \(\) => false,/")
        ->and($game)->toContain('this.tvDirector = TV_DIRECTOR_STANDIN;')
        // Fetched with the warm-up, on a phone (which has no demo) only when idle after `ready`: 12.8 KB gzip less
        // before the start. The car-shot setting the stand-in dropped is applied again.
        ->and($game)->toMatch('/if \(!this\.lowPower\) \{\s*void this\.#loadTvDirector\(\);\s*\}\s*(?:\/\/[^\n]*\n\s*)*return shadowModuleReady\.then\(/')
        ->and($game)->toMatch('/this\.warmedUp = true;\s*(?:\/\/[^\n]*\n\s*)*if \(this\.lowPower\) \{\s*whenIdle\(\(\) => \{\s*if \(!this\.disposed && !this\.failed\) \{\s*void this\.#loadTvDirector\(\);/')
        ->and(substr_count($game, 'void this.#loadTvDirector();'))->toBe(2)
        ->and($game)->toMatch('/this\.tvDirector = createTvDirector\(this\.camera, this\.track, this\.circuit, this\.tvDirectorOptions\);\s*this\.#applyFlickerSafe\(\);/')
        // The camera's own near plane, taken in the constructor: the live camera may sit onboard when the chunk lands.
        ->and($game)->toContain('near: this.camera.near,')
        // W3a TVD: the phone path, and a desktop without post-fx, film from the heli (TVD-3: a low slot hands over to it before the car passes;
        // TVD-3c: fixed trackside cameras on the director's PHONE_STILL stretches), with no car shot; „Без мигащи
        // ефекти“ (else reduced motion) films from fixed trackside cameras, with or without visualsV2, set before
        // the early return; the stand-in takes it too.
        ->and($game)->toMatch('/near: this\.camera\.near,\s*loop: true,\s*(?:\/\/[^\n]*\n\s*)*lowPower: this\.lowPower \|\| this\.quality\.postFx === false,\s*\};\s*this\.tvDirector = TV_DIRECTOR_STANDIN;/')
        ->and($game)->toMatch('/setCarShots\(\) \{\},\s*setFlickerSafe\(\) \{\},\s*dispose\(\) \{\},\s*\}\);/')
        ->and($game)->toMatch('/this\.#applyCarShots\(\);\s*(?:\/\/[^\n]*\n\s*)*this\.tvDirector\?\.setFlickerSafe\(\(this\.flickerSafeSetting \?\? this\.reducedMotion === true\) === true\);/')
        // W3a TVD-2: a heli that follows the car feeds its speed to the road (the stand-in has no shot: 0).
        ->and($game)->toMatch('/const alongSpeed = view === \x27tv\x27 && !this\.tvDirector\.onCar && this\.tvDirector\.shot\?\.follow !== true \? 0 : Math\.abs\(speed\);/')
        // The demo and the replay wait for the chunk; the lowPower guard stays before the wait.
        ->and($game)->toMatch('/async startAttract\(\) \{.*?if \(this\.lowPower \|\| this\.attractId !== null \|\| this\.running \|\| this\.disposed \|\| !this\.warmedUp\) \{\s*return;\s*\}\s*const director = await this\.#loadTvDirector\(\);/s')
        // A reset or stopReplay while startReplay waits drops it.
        ->and($game)->toContain('const request = ++this.replayRequest;')
        ->and($game)->toMatch('/stopReplay\(\) \{\s*\/\/[^\n]*\n\s*this\.replayRequest\+\+;/')
        // The page awaits it; the dialogs' replay buttons are busy while the chunk loads.
        ->and($page)->toContain('if (await game.value?.startReplay()) {')
        ->and(substr_count($page, 'const replayLoading = ref(false);'))->toBe(2)
        // One in the result's footer (step 7 W6.10), one in the podium's.
        ->and(substr_count($page, ':disabled="replayLoading"'))->toBe(2)
        ->and(substr_count($page, '@click="playReplay"'))->toBe(2)
        ->and($page)->not->toContain('@click="startReplay"');

    // With a client build (GAME_BUILD_DIR as for the chunk ceilings): the
    // director is a dynamic import of the Game chunk, and the Game chunk
    // carries none of it (the shot cycle is the director's alone).
    $buildDir = rtrim((string) (getenv('GAME_BUILD_DIR') ?: public_path('build')), '/\\');
    if (! is_file($buildDir.'/manifest.json')) {
        return;
    }
    $manifest = json_decode((string) file_get_contents($buildDir.'/manifest.json'), true, flags: JSON_THROW_ON_ERROR);
    $chunks = array_values(array_filter($manifest['resources/js/Pages/Game/Index.vue']['dynamicImports'] ?? [], fn (string $key): bool => (bool) preg_match('/^_Game-[\w-]+\.js$/', $key)));
    expect($chunks)->toHaveCount(1)
        ->and($manifest[$chunks[0]]['dynamicImports'] ?? [])->toContain('resources/js/game/tvDirector.js')
        ->and((string) file_get_contents($buildDir.'/'.$manifest[$chunks[0]]['file']))->not->toContain('"post","post","heli","post","tcam"');
});

it('духът на съперника е с цвета от договора', function () {
    $boot = (string) file_get_contents(resource_path('js/game/carBoot.generated.js'));
    $page = gamePageSource();
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    // The race / leaderboard rival's ghost tint is the contract's (≥ 12 OKLab
    // ×100 from every rival palette in all four vision types): the 3D ghost
    // reads it from the boot module, the minimap dot (type 4) is a copy,
    // because the page imports no game module.
    preg_match('~"ghosts":\s*\{[^}]*"rival":\s*"(#[0-9A-Fa-f]{6})"~', $boot, $tint);
    preg_match('~const DOT_COLORS = \[([^\]]*)\];~', $page, $dots);
    preg_match_all("~'(#[0-9a-f]{6})'~", $dots[1] ?? '', $colours);

    expect($tint[1] ?? null)->not->toBeNull()
        ->and($colours[1][4] ?? null)->toBe(strtolower($tint[1] ?? ''))
        ->and($game)->not->toContain('0xe879f9')
        ->and($game)->toContain('GHOST_TINTS.rival')
        ->and(preg_match("~(?:from\\s*|import\\s*\\(\\s*)['\"][^'\"]*/(?:carBoot\\.generated|rivalTags)(?:\\.js)?['\"]~", $page))->toBe(0);
});

it('етикетите на съперниците: слой над платното, само извън кокпита', function () {
    $page = gamePageSource();
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    preg_match('~<div\b[^>]*\bref="rivalTagLayer"[^>]*>~s', $page, $layer);
    preg_match('~\bclass="([^"]*)"~', $layer[0] ?? '', $classes);
    $classes = preg_split('/\s+/', $classes[1] ?? '');

    // The page owns the layer, Game the spans in it: decorative for screen
    // readers, never in the way of a tap, out of the ad frame / photo / clip
    // with the HUD, and its own stacking context under the HUD.
    expect($page)->toContain('const rivalTagLayer = ref(null);')
        ->and($page)->toContain('tagLayer: rivalTagLayer.value,')
        ->and($layer[0] ?? '')->toContain('aria-hidden="true"')
        ->and($layer[0] ?? '')->toContain('v-show="!capture && !capturing"')
        ->and($classes)->toContain('pointer-events-none', 'absolute', 'inset-0', 'isolate', 'overflow-hidden')
        // After the canvas, before the HUD.
        ->and(strpos($page, 'ref="rivalTagLayer"'))->toBeGreaterThan((int) strpos($page, '<canvas :key="canvasKey" ref="canvas"'))
        ->and(strpos($page, 'ref="rivalTagLayer"'))->toBeLessThan((int) strpos($page, 'class="game-hud"'));

    // One tag set per Game, drawn in the chase and TV views, never onboard,
    // on a phone not through the start lights (the grid stacked them into the
    // lights panel); in chase the followed car culls the rivals beside or
    // behind it (their tags landed in the phone's pedals).
    expect(substr_count($game, 'createRivalTags('))->toBe(1)
        ->and($game)->toContain("this.rivalTags?.update(this.camera, view !== 'onboard' && !(this.lowPower && this.launch !== null), view === 'chase' ? this.carRig : null);");
});

it('изоставена игра не остава в паметта — нито през споделените ресурси, нито през импорта', function () {
    $page = gamePageSource();
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    // Module scope: Vite's preload helper keeps the wrapped arrow alive for
    // the page's life; created inside startGame it kept the first Game with it.
    $module = strpos($page, "const importGameModule = () => import('@/game/Game.js');");
    $setup = strpos($page, '<script setup>');

    expect($module)->toBeInt()
        ->and($setup)->toBeInt()
        ->and($module)->toBeLessThan($setup)
        ->and(substr_count($page, "import('@/game/Game.js')"))->toBe(1)
        // Shared resources (car template, blur/blob textures, noise) leave the
        // dead renderer before it is disposed; its shader hook and the page's
        // callbacks go too.
        ->and($game)->toMatch('/dispose\(\) \{\s*this\.disposed = true;.*?const uploaded = this\.#uploadedResources\(\);/s')
        ->and($game)->toMatch("/for \(const resource of uploaded\) \{\s*resource\.dispatchEvent\(\{ type: 'dispose' \}\);\s*\}\s*this\.renderer\.dispose\(\);/")
        ->and($game)->toMatch('/this\.renderer\.forceContextLoss\(\);\s*\}\s*this\.#releasePageHandles\(\);/')
        ->and($game)->toContain('this.renderer.debug.onShaderError = null;');
});

it('грешка в кода при създаването не се представя за отказан WebGL контекст', function () {
    $page = gamePageSource();

    expect($page)->toContain('throw creationFailure(cause, creation, canvas.value);')
        ->and($page)->toContain("const refused = creation.status() !== 'none' || CONTEXT_REFUSED_PATTERN.test(message);")
        ->and($page)->toContain("return refused ? cause : tagFailure('unknown', cause, `create_\${cause?.name ?? 'error'}`);")
        // The failed Game's context is released at once, not at GC.
        ->and($page)->toContain("element?.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();")
        // The report of a load-stage failure keeps the canvas and the tier.
        ->and($page)->toMatch('/failedContext = failureContextNow\(game\.value\);\s*loadStage = null;\s*teardown\(\);/')
        ->and($page)->toContain('handleFailure(failedCopy, { context: failedContext });');
});

it('повторна загуба пита браузъра дали е блокиран, а блокът идва преди бюджета', function () {
    $page = gamePageSource();
    $policy = (string) file_get_contents(resource_path('js/game/recoveryPolicy.js'));

    expect($page)->toContain("copy.reason === 'context_lost' && browserHints.value.chromium && isRepeatLoss(recoveryState, at)")
        ->and($page)->toMatch('/\? probeWebGL\(\)\.blocked\s*: null;/')
        // The lighter look the policy asks for (after a block: this page load only).
        ->and($page)->toContain("useSafeGraphics(decision.action === 'safe_retry' ? copy.reason : 'webgl_blocked');")
        ->and($policy)->toMatch('/if \(repeat && chromium && blocked !== false\) \{.*?\}\s*if \(chain\.automatic >= MAX_AUTOMATIC_RECOVERIES\)/s');
});

it('изгубен контекст под резултата чака играча да го напусне', function () {
    $page = gamePageSource();
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    expect($page)->toContain("if (decision.action === 'rebuild' && target && onStage && runtimeStage() === 'finished') {")
        ->and($page)->toMatch('/const newLap = \(\) => \{\s*if \(runDeferredRebuild\(\)\) \{/')
        ->and($page)->toMatch('/const newRace = \(\) => \{\s*if \(runDeferredRebuild\(\)\) \{/')
        ->and($page)->toMatch('/rebuildToken \+= 1;\s*deferredRebuild = null;/')
        // The dead game underneath takes no restart key and no replay.
        ->and($game)->toMatch('/this\.onKeyDown = \(event\) => \{.*?if \(this\.failed\) \{\s*return;/s')
        ->and($game)->toContain('if (this.failed || !this.lastLapFrames || this.lastLapFrames.length < 6) {');
});

it('панелът на отказа държи фокуса, а затварянето го връща на картата на пистата', function () {
    $page = gamePageSource();
    $panel = (string) file_get_contents(resource_path('js/Components/Game/GameFailurePanel.vue'));

    expect($panel)->toContain("document.addEventListener('keydown', onKeydown);")
        ->and($panel)->toContain("document.addEventListener('focusin', onFocusIn);")
        ->and($panel)->toContain("document.removeEventListener('keydown', onKeydown);")
        ->and($panel)->toContain("appRoot = document.getElementById('app');")
        // The hidden „Копирай" inside the closed <details> is not the last stop.
        ->and($panel)->toContain('.filter((element) => !insideClosedDetails(element) && isShown(element));')
        ->and($panel)->toContain('@mousedown="onBackdropMouseDown"')
        ->and($panel)->not->toContain('@keydown="onKeydown"')
        ->and($page)->toMatch("/if \(id === 'close' \|\| !target\) \{.*?void focusReturnTrack\(\);/s");
});

it('обобщението на карането не пази броя текстури — политиката го изброява само при грешки', function () {
    $page = gamePageSource();

    preg_match('/const sessionHardwareContext = \(\) => \{(.*?)\n\};/s', $page, $body);

    expect($body[1] ?? '')->toContain('gpu_family')
        ->and($body[1] ?? '')->not->toContain('max_textures');
});

it('посещението носи етикетите на линка — без идентификатори на кликове и без пипане на адреса', function () {
    $page = gamePageSource();

    preg_match('/let visitLabels = null;\s*const recordVisit = \(kind, data = null, keepalive = false\) => \{(.*?)\n\};/s', $page, $body);

    // Read inside recordVisit (the page renders on the server too, where
    // there is no location), once per page load, into both payloads.
    expect($body[1] ?? '')->toContain('new URLSearchParams(window.location.search)')
        ->and($body[1] ?? '')->toContain("['src', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content']")
        ->and($body[1] ?? '')->toContain("visitLabels.landing = query.get('track');")
        ->and($body[1] ?? '')->toContain("const payload = { kind, device: isMobileDevice() ? 'mobile' : 'desktop', ...visitLabels };")
        // Step 7 W4.18 (PAGE): TELEMETRY's fetch, so that keepalive carries an
        // abandon and the first minute out with the page; an abandon names the
        // track still loading.
        ->and($body[1] ?? '')->toContain('void sendGameVisit(payload, keepalive);')
        ->and($body[1] ?? '')->toContain('const slug = selectedTrack.value?.slug ?? loadingSlug.value;')
        ->and($page)->not->toContain("window.axios.post('/game/visit'")
        ->and($page)->not->toContain('fbclid')
        ->and($page)->not->toContain('gclid')
        ->and($page)->not->toContain('history.replaceState');
});

it('гостът с чисто време може и да се регистрира направо — с етикета на играта', function () {
    $page = gamePageSource();

    // Both guest saves (lap and race) keep the login path through
    // /game/save-lap and offer registration with src=game beside it. The same
    // path stands beside the words for an ended session (both dialogs), and
    // in the lobby's line for what waits here.
    expect(substr_count($page, 'href="/game/save-lap"'))->toBe(5)
        ->and(substr_count($page, ":href=\"route('register', { src: 'game' })\""))->toBe(2)
        // Both notes promise the way back and the automatic save (growth plan
        // §2.11); the old „при следващото отваряне“ hedge (X34) is gone.
        ->and(substr_count($page, 'Регистрирай се и те връщаме тук — времето влиза в класацията само. Пазим го 24 часа.'))->toBe(2)
        ->and($page)->not->toContain('при следващото отваряне на играта');

    // The promise holds only because the register page itself sends a
    // src=game visitor back to /game after signing up (the stash is sent on
    // that mount). Without it the notes above would lie.
    $this->get(route('register', ['src' => 'game']))
        ->assertOk()
        ->assertSessionHas('url.intended', route('game', absolute: false))
        ->assertInertia(fn (Assert $register) => $register
            ->component('Auth/Register')
            ->where('source', 'game')
        );
});

it('първото каране е соло; ?mode= и последният избор на превключвателя решават след това', function () {
    $page = gamePageSource();

    preg_match('/const beginLap = \(\) => \{(.*?)\n\};/s', $page, $beginLap);

    // firstRun.js initialMode(): a race rival forces a race, a duel forces
    // solo, then ?mode=, then the remembered pick, otherwise solo.
    expect($page)->toContain("const rivals = ref('solo');")
        ->and($page)->not->toContain("const rivals = ref('race');")
        ->and($page)->toContain("rivals.value = initialMode({ urlMode: params.get('mode'), remembered: settings.value.mode, rivalParam, raceRivalParam });")
        // Only a tap on the switch remembers a mode: never a link or ?mode=.
        ->and(substr_count($page, 'settings.value.mode = '))->toBe(1)
        ->and($page)->toMatch('/const selectMode = \(mode\) => \{.*?settings\.value\.mode = mode;/s')
        // The new settings are validated like the others and start unset.
        ->and($page)->toContain("case 'mode':")
        ->and($page)->toContain("case 'controls':")
        ->and($page)->toContain("case 'autoThrottle':")
        ->and($page)->toContain("case 'brakeCue':")
        ->and($page)->toMatch('/\bmode:\s*null,/')
        ->and($page)->toMatch('/\bcontrols:\s*null,/')
        ->and($page)->toMatch('/\bautoThrottle:\s*null,/')
        ->and($page)->toMatch('/\bbrakeCue:\s*true,/')
        // „Карай“ ends the first run, sets the phone's automatic throttle from
        // the setting (no longer a hard false) and the braking cue.
        ->and($beginLap[1] ?? '')->toContain('markFirstRunDone(localStore());')
        ->and($beginLap[1] ?? '')->toContain('instance.autoThrottle = isMobile.value && autoThrottleOn.value;')
        ->and($beginLap[1] ?? '')->toContain('instance.setBrakeCue?.(settings.value.brakeCue);')
        ->and($beginLap[1] ?? '')->not->toContain('instance.autoThrottle = false;')
        // The first run's compact pre-start: one question, the rest folded.
        ->and($page)->toContain('compactPreStart.value = isFirstRun({ storage: localStore(), hasCountedLap: knownPlayer() });')
        ->and($page)->toContain('Как ще завиваш?')
        ->and($page)->toContain('⚙ Още настройки')
        ->and($page)->toContain('Или: състезание срещу ${RIVAL_COUNT} съперници →');

    // A first race from the compact pre-start still shows what costs time
    // (the full rule is folded under „⚙ Още настройки“).
    preg_match('/<div v-if="compactPreStart" class="prestart-compact mt-5 space-y-4">(.*?)<!-- The full settings;/s', $page, $compact);
    expect($compact[1] ?? '')->toMatch('/<p v-if="rivals === \'race\'"[^>]*>\s*Наказание: \+\{\{ RACE_PENALTY_SECONDS \}\}&nbsp;с за всеки срязан завой и за удар отзад\./')
        // After „Карай“ a portrait browser turns the stage sideways (iPhone and
        // in-app browsers cannot lock it): the compact phone block says so, not
        // only the folded settings; a phone held sideways is not told (W1 lens).
        ->and($compact[1] ?? '')->toMatch('/<div v-if="isMobile" class="prestart-first" role="group"[^>]*>.*?<p class="prestart-turn [^"]*">\s*↻ След „Карай“ обърни телефона хоризонтално\..*?<div v-else/s')
        ->and($page)->toMatch('/@media \(orientation: landscape\) \{\s*\.prestart-turn \{\s*display: none;/')
        // A phone held sideways (W1 lens): the tile and the km line go, the question
        // sits beside its aids, and the street note sits beside the goal in the footer.
        ->and($page)->toMatch('/@media \(orientation: landscape\) and \(max-height: 500px\) \{.*?\.prestart-heading svg,\s*\.prestart-meta \{\s*display: none;.*?\.prestart-first \{\s*display: grid;/s')
        ->and($page)->toMatch('/<p id="prestart-goal"[^>]*>.*?<span v-if="promoStreetFirstRun"[^>]*>Градска писта: стените са близо\. Светне ли „СПИРАЙ“, спирай\.<\/span>\s*<\/p>/s');
});

it('W3.7: автоматичната газ остава на телефона; „Ръчна газ“ е в ⚙, в паузата и се предлага веднъж', function () {
    $page = gamePageSource();
    $settings = gamePageFile('Components/Game/GamePrestartSettings.vue');
    $sheet = gamePageFile('Components/Game/GamePauseSheet.vue');
    $result = gamePageFile('Components/Game/GameResultDialog.vue');

    preg_match('/const autoThrottleOn = computed\(\(\) => autoThrottleFor\(\{(.*?)\}\)\);/s', $page, $autoThrottle);
    preg_match('/const setManualThrottle = \(manual\) => \{(.*?)\n\};/s', $page, $manual);
    preg_match('/const offerThrottleQuestion = \(moment, extra = \{\}\) => \{(.*?)\n\};/s', $page, $offer);
    preg_match('/const onFinish = \(res\) => \{(.*?)\n\};/s', $page, $onFinish);
    preg_match('/const beginLap = \(\) => \{(.*?)\n\};/s', $page, $beginLap);

    // On for good (firstRun.js autoThrottleFor): it no longer switches itself
    // off after the first finished lap, so no first-lap flag is kept.
    expect($autoThrottle[1] ?? '')->toContain('setting: settings.value.autoThrottle,')
        ->and($autoThrottle[1] ?? '')->not->toContain('firstLapDone')
        ->and($page)->not->toContain('effectiveAutoThrottle(')
        ->and($page)->not->toContain('autoThrottleExpired(')
        ->and($page)->not->toContain('FIRST_LAP_DONE_KEY')
        ->and($page)->not->toContain('markFirstLapDone')
        // A phone run on „Ръчна газ“ gets the one-time throttle hint.
        ->and($page)->toContain('const manualThrottleNew = computed(() => isMobile.value && !autoThrottleActive.value);')
        // „Ръчна газ“ is remembered and, on a phone that drives, applied at once.
        ->and($manual[1] ?? '')->toContain('settings.value.autoThrottle = manual !== true;')
        ->and($manual[1] ?? '')->toMatch('/if \(isMobile\.value && mobileDriving\.value && game\.value\) \{\s*autoThrottleActive\.value = autoThrottleOn\.value;\s*game\.value\.autoThrottle = autoThrottleOn\.value;/s')
        // In ⚙ and in the pause sheet, for phones; „Автоматична газ“ is gone.
        ->and($settings)->toMatch('/<label v-if="isMobile"[^>]*>\s*<input[^>]*:checked="!autoThrottleOn"\s*@change="setManualThrottle\(\$event\.target\.checked\)"\s*\/>\s*<span class="min-w-0">\s*<span class="block text-sm font-bold text-zinc-100">Ръчна газ<\/span>/s')
        ->and($sheet)->toMatch('/<label v-if="isMobile"[^>]*>\s*<input[^>]*:checked="!autoThrottleActive"\s*@change="setManualThrottle\(\$event\.target\.checked\)"\s*\/>\s*<span class="min-w-0">\s*<span class="block text-sm font-bold text-zinc-100">Ръчна газ<\/span>/s')
        ->and($page)->not->toContain('>Автоматична газ<')
        // The question (firstRun.js throttleQuestionDue): at a phone's second
        // start and on the result of the first lap under Сребро, marked asked
        // the moment it shows, so it never comes twice.
        ->and($offer[1] ?? '')->toContain('asked: throttleAskedThisVisit || throttleAsked(localStore()),')
        // LB-A38: asked once its card has rendered, never when the page only decides to show it.
        ->and($offer[1] ?? '')->toContain('throttleQuestion.value = moment;')
        ->and($offer[1] ?? '')->not->toContain('markThrottleAsked(')
        ->and($page)->toMatch('/const throttleQuestionShown = \(\) => \{\s*if \(throttleAskedThisVisit\) \{\s*return;\s*\}\s*throttleAskedThisVisit = true;\s*markThrottleAsked\(localStore\(\)\);\s*\};/')
        ->and(substr_count($page, 'markThrottleAsked('))->toBe(1)
        ->and($page)->toMatch("/compactPreStart\\.value = isFirstRun\\(\\{ storage: localStore\\(\\), hasCountedLap: knownPlayer\\(\\) \\}\\);\\s*\\/\\/[^\\n]*\\n\\s*offerThrottleQuestion\\('start', \\{ firstRun: compactPreStart\\.value \\}\\);/")
        ->and($onFinish[1] ?? '')->toContain("offerThrottleQuestion('silver', {")
        ->and($onFinish[1] ?? '')->toContain(".includes('silver'),")
        ->and($beginLap[1] ?? '')->toContain('throttleQuestion.value = null;')
        ->and($settings)->toMatch('/v-if="throttleQuestion === \'start\'"\s*@vue:mounted="throttleQuestionShown"/')
        ->and($result)->toMatch('/v-if="throttleQuestion === \'silver\'"\s*@vue:mounted="throttleQuestionShown"/')
        ->and(substr_count($page, '@click="answerThrottleQuestion(true)"'))->toBe(2)
        ->and(substr_count($page, '@click="answerThrottleQuestion(false)"'))->toBe(2)
        // Who counts as a returning player is unchanged.
        ->and($page)->toContain('firstRun.value = isFirstRun({ storage: localStore(), hasCountedLap: knownPlayer() });')
        ->and($page)->toContain('const knownPlayer = () => props.hasCountedLap || deviceHistory.visited;')
        // Read once at mount, before this visit's own settings are saved.
        ->and($page)->toMatch('/deviceHistory = readDeviceHistory\(localStore\(\)\);\s*firstRun\.value = isFirstRun\(/')
        ->and($page)->toContain("const PERSONAL_GHOST_PREFIX = 'padok-ghost-';")
        // Only settings saved before this release are a visit: this release
        // saves them on load, before „Карай“, so a visitor who loaded the game
        // and left keeps the first run (first-run-selftest: load → leave → reload).
        ->and($page)->toContain('history.visited = history.lapped || settingsPredateRelease(storage.getItem(SETTINGS_KEY));')
        ->and($page)->not->toContain('storage.getItem(SETTINGS_KEY) !== null');

    // The prefix is Game.js's own ghost key.
    expect((string) file_get_contents(resource_path('js/game/Game.js')))
        ->toContain('const ghostKey = (slug) => `padok-ghost-${slug}`;');
});

it('W3.4: състезанието има ниво и дължина; класацията и духът на съперника са по табло', function () {
    $page = gamePageSource();
    $index = gamePageFile('Pages/Game/Index.vue');
    $settings = gamePageFile('Components/Game/GamePrestartSettings.vue');
    $podium = gamePageFile('Components/Game/GamePodiumDialog.vue');
    $levels = gamePageFile('game/raceLevels.js');

    preg_match('/const beginLap = \(\) => \{(.*?)\n\};/s', $page, $beginLap);
    preg_match('/const submitRace = async \(outcome, trace\) => \{(.*?)\n\};/s', $page, $submitRace);
    preg_match('/instance\.onRaceFinish = \(raceOutcome\) => \{(.*?)\n        \};/s', $page, $onRaceFinish);

    // The choice: the player's last pick, else the device's first race (LB-8,
    // raceLevels.js FIRST_RACE: Новак · Спринт on a phone and on a desktop).
    expect($page)->toMatch('/\braceLevel:\s*null,/')
        ->and($page)->toMatch('/\braceLaps:\s*null,/')
        ->and($page)->toContain("case 'raceLevel':")
        ->and($page)->toContain("case 'raceLaps':")
        ->and($page)->toContain('const raceChoice = computed(() => raceRivalBoard.value ?? raceChoiceFor({')
        ->and($page)->toContain('remembered: { level: settings.value.raceLevel, laps: settings.value.raceLaps },')
        ->and($levels)->toContain("phone: Object.freeze({ level: 'novak', laps: 1 }),")
        ->and($levels)->toContain("desktop: Object.freeze({ level: 'novak', laps: 1 }),")
        // „Карай“ hands Game both (C6); the result goes to that board (C7).
        ->and($beginLap[1] ?? '')->toContain("instance.setOpponents(rivals.value === 'race' ? RIVAL_COUNT : 0, { raceLevel: raceChoice.value.level, raceLaps: raceChoice.value.laps });")
        ->and($submitRace[1] ?? '')->toMatch('/race_version: outcome\.raceVersion,\s*\/\/[^\n]*\n\s*level: outcome\.level,\s*laps: outcome\.laps,/')
        ->and($onRaceFinish[1] ?? '')->toMatch('/race_version: raceOutcome\.raceVersion,\s*level: raceOutcome\.level,\s*laps: raceOutcome\.laps,/')
        // The board and the rival's ghost are asked for by board key.
        ->and($index)->toContain('const raceBoardParams = (race) => ({ race_level: race.level, race_laps: race.laps });')
        ->and($index)->toContain('await window.axios.get(`/game/leaderboard/${slug}`, { params: raceBoardParams(boardRace.value) });')
        ->and($index)->toContain('.get(`/game/race-ghost/${track.slug}/${raceRivalUserId}`, { params: raceBoardParams(raceChoice.value) })')
        ->and($index)->toContain('@click="startGame(track, null, row.user_id, { raceBoard: boardRace })"')
        // A race rival's board rides along every retry and arrives with a link (board=).
        ->and($index)->toContain('failureTrack = { track, rivalUserId, raceRivalUserId, raceBoard };')
        ->and($index)->toContain('raceRivalBoard.value = raceRivalUserId === null ? null : readBoardKey(boardKeyOf(raceBoard));')
        ->and(substr_count($index, 'raceBoard: failureTrack.raceBoard'))->toBe(1)
        // The copy follows the race, never a fixed „3 обиколки“ or П6.
        ->and($index)->toContain('? prestartRaceLine(raceChoice)')
        ->and($index)->toContain('? raceGoalLine(raceChoice)')
        ->and($index)->toContain('Общо време за {{ lapsPhrase(boardRace.laps) }} срещу {{ RIVAL_COUNT }} съперници,')
        ->and($page)->not->toContain('${raceTotalLaps} обиколки')
        ->and($page)->not->toContain('П${RIVAL_COUNT + 1}')
        ->and($page)->not->toContain('П{{ RIVAL_COUNT + 1 }}')
        ->and($settings)->toContain('(ти си П{{ raceGridPosition }})')
        ->and($settings)->toContain('v-for="opt in RACE_LEVEL_OPTIONS"')
        ->and($settings)->toContain('v-for="opt in RACE_FORMAT_OPTIONS"')
        ->and($podium)->toContain('{{ trackNameBg(selectedTrack) }} · {{ raceBoardLabel(podiumRace) }}')
        ->and($podium)->toContain(':level="podiumRace.level"')
        // Brand rule: the new copy never says "F1".
        ->and($levels)->not->toContain('F1');
});

it('W3.6: официалният дух е Чичо Падок, с Бронз, Сребро и Злато', function () {
    $index = gamePageFile('Pages/Game/Index.vue');
    $result = gamePageFile('Components/Game/GameResultDialog.vue');
    $shareBar = gamePageFile('Components/Game/GameShareBar.vue');
    $targets = gamePageFile('game/lapTargets.js');
    $game = gamePageFile('game/Game.js');

    // Game names him and hands over his targets from the ghost JSON (C3, C6).
    expect($game)->toContain("name: ghost.official ? 'Чичо Падок' : null,")
        ->and($game)->toContain('tiers: ghost.official ? ghost.tiers ?? null : null,')
        ->and($game)->toContain("tiers: parsed.tiers !== null && typeof parsed.tiers === 'object' ? parsed.tiers : null,")
        ->and($targets)->toContain("export const OFFICIAL_GHOST_NAME = 'Чичо Падок';")
        // „Цел“ stays the label on his number (roadmap W3.6, A6.2); one of his
        // targets on the chip is named by the target („Бронз“).
        ->and($targets)->toContain("const TARGET_LABELS = Object.freeze({ official: 'Цел', personal: 'Личен' });")
        ->and($targets)->toContain("return (typeof target.tier === 'string' ? nonEmptyName(target.name) : null) ?? TARGET_LABELS.official;")
        // The page keeps him per track (from lap 2 the target is the personal
        // best); the chip compares with the next target not beaten, also from
        // lap 2 on. The board brings him to every device (`official`; a server
        // without it sends none). His targets are a lazy module: import() on
        // the page, a static import only in the lazy result.
        ->and($index)->toContain('officialTargetObjects.value = { ...officialTargetObjects.value, [slug]: next };')
        ->and($index)->toContain("const loadLapTiers = () => import('@/game/lapTiers.js').then((module) => {")
        ->and($index)->not->toMatch("~^import [^;]*from '@/game/lapTiers\\.js';~m")
        ->and($index)->toContain('const chip = splitChip(sectorIndex, cumulativeSeconds, lapTiers?.chipTarget(target.value, tierBestMs.value, officialTargetHere.value) ?? target.value);')
        ->and($index)->toContain('loadLapTiers().then((module) => isCurrent() && rememberOfficialTarget(module.officialFromBoard(data.official))).catch(() => {});')
        ->and($result)->toContain("import { officialTiers, tierResultLine, tierStanding, topTier } from '@/game/lapTiers.js';")
        // The result: his targets, the ones won, the next; the share's claim.
        ->and($result)->toContain('{{ OFFICIAL_GHOST_NAME }}:')
        ->and($result)->toContain('{{ resultTierLine.text }}')
        ->and($result)->toContain(':tier="resultShareTier"')
        ->and($result)->toContain(':beat-official="resultBeatOfficial"')
        ->and($shareBar)->toContain("tier: props.kind === 'lap' ? props.tier : null,")
        ->and($shareBar)->toContain("beatOfficial: props.kind === 'lap' && props.beatOfficial,")
        ->and($shareBar)->toContain("level: props.kind === 'race' ? props.level : null,");
});

it('W3.3: подсказката за стената идва от Game и остава и под 3-2-1', function () {
    $index = gamePageFile('Pages/Game/Index.vue');
    $hints = gamePageFile('game/firstRun.js');
    $game = gamePageFile('game/Game.js');

    // Game sends the sim's wallPinned (SIM's Game.js hunk); the hint fires on it.
    expect($game)->toContain('wallPinned: sim.wallPinned === true,')
        ->and($hints)->toContain('} else if (telemetry.wallPinned === true) {')
        // First in the order, so the recovery 1.25 s after it does not replace
        // it, and drawn in the recovery overlay like the recover hint.
        ->and($hints)->toContain("export const HINT_ORDER = Object.freeze(['wall', 'recover', 'limits', 'throttle', 'brake']);")
        ->and($index)->toContain('HINT_ORDER.indexOf(hint.id) >= HINT_ORDER.indexOf(coachHint.value.id)')
        ->and($index)->toContain("const recoverHintInOverlay = computed(() => (coachHint.value?.id === 'recover' || coachHint.value?.id === 'wall')")
        // The copy is true with this sim: no "the brake reverses" (physics.js
        // stops a braked car below 0.3 m/s).
        ->and($hints)->toContain("wall: 'Заседна в стената? Завий настрани или изчакай.',");
});

it('отказано накланяне остава бутони и при следващото каране', function () {
    $page = gamePageSource();

    preg_match('/const fallBackToButtons = \(\) => \{(.*?)\n\};/s', $page, $fallBack);

    expect($fallBack[1] ?? '')->toContain("controlMode.value = 'buttons';")
        ->and($fallBack[1] ?? '')->toContain("settings.value.controls = 'buttons';")
        // Every failure path goes through it: a refusal, no data, an exception.
        ->and(substr_count($page, 'fallBackToButtons();'))->toBe(3);
});

it('телефонът на първо каране тръгва от пистата за първо каране, а изричен ?track= винаги печели', function () {
    $page = gamePageSource();
    $hero = (string) file_get_contents(resource_path('js/Components/Game/GameLobbyHero.vue'));

    // The lobby order comes from firstRun.js landingPlan, fed with the
    // server's first-run track and the link's own ?track=.
    expect($page)->toContain('const landing = computed(() => landingPlan({')
        ->and($page)->toContain('explicitTrack: explicitTrackParam.value,')
        ->and($page)->toContain('firstRunTrack: props.firstRunTrack,')
        ->and($page)->toContain('const orderedTracks = computed(() => landing.value.order.map(trackBySlug).filter(Boolean));')
        // A link that names a known track starts it; the lobby prefetch waits
        // for a lobby that is actually shown.
        ->and($page)->toMatch("/if \\(autoStartTrack\\) \\{.*?startGame\\(autoStartTrack, rivalId, raceRivalId, \\{ raceBoard: readBoardKey\\(params\\.get\\('board'\\)\\) \\}\\);\\s*\\} else \\{.*?scheduleLobbyPrefetch\\(\\);\\s*\\}/s")
        ->and($page)->toContain(':week-chip="weekChip"')
        ->and($page)->toContain('@drive-week="weekChip && startGame(trackBySlug(weekChip.slug))"')
        ->and($hero)->toContain("defineEmits(['drive', 'drive-week']);")
        // Off-season rotation weeks (WeekTrackResolver::KIND_ROTATION) have no race weekend.
        ->and($hero)->toContain("{{ weekChip.rotation ? 'Зимна купа' : 'Пистата на уикенда' }}: {{ weekChip.name }}")
        ->and($page)->toContain('weekTrackKind: { type: String, default: null },')
        ->and($page)->toContain("rotation: props.weekTrackKind === 'rotation'")
        ->and($page)->toContain(':week-track-kind="weekTrackKind"')
        ->and(substr_count($page, "import('@/game/Game.js')"))->toBe(1);

    // The lobby never imports the Game chunk: a failed dynamic import() is
    // cached for the page's life, so an import that failed in the lobby would
    // fail „Карай“ too. W1.16: it fetch()es the chunk, the engine worklet and
    // the car into the HTTP cache (lobbyPrefetch.js has no import() at all)
    // at the server's URLs, which GameLobbyAssetsTest pins against the build.
    preg_match('/lobbyPrefetcher \?\?= createLobbyPrefetcher\(\{(.*?)\}\);/s', $page, $prefetcher);
    preg_match('/const startGame = async \(.*?\n\};/s', $page, $startGame);
    expect($prefetcher[1] ?? '')->not->toContain('importGame')
        ->and($prefetcher[1] ?? '')->not->toMatch('/withChunk:\s*true/')
        ->and($prefetcher[1] ?? '')->toContain('chunkUrl: props.lobbyAssets?.chunk ?? null,')
        ->and($prefetcher[1] ?? '')->toContain('workletUrl: props.lobbyAssets?.worklet ?? null,')
        ->and($prefetcher[1] ?? '')->toContain('carUrl: props.lobbyAssets?.car ?? null,')
        ->and($prefetcher[1] ?? '')->toContain('canRunGame,')
        // Its comments explain why; its code has no import() at all.
        ->and(preg_replace('#/\*.*?\*/|//[^\n]*#s', '', (string) file_get_contents(resource_path('js/game/lobbyPrefetch.js'))))->not->toMatch('/\bimport\s*\(/')
        // „Карай“ stops the warm-up before the game asks for its own files:
        // a queued low-priority request would only duplicate them.
        ->and($startGame[0] ?? '')->toMatch('/lobbyPrefetcher\?\.stop\(\);\s*naturePrefetcher\?\.stop\(track\.slug\);\s*loading\.value = true;/')
        // The nature of the circuit in front of the player follows the chunk,
        // the worklet and the car, never beside them and never once a start is
        // under way (naturePrefetch.js; its selftest holds the addresses to
        // the ones the game asks for). A press asks it for nothing new.
        ->and($page)->toMatch('/void warmed\.then\(\(\) => \{\s*if \(!selectedTrack\.value && !loading\.value\) \{\s*lobbyNature\(\)\.open\(slug\);/')
        ->and(substr_count($page, 'lobbyNature().choose(slug);'))->toBe(2)
        ->and($page)->toContain('circuits: isMobileDevice() ? 2 : 4,')
        ->and($page)->toContain('filesFor: (slug) => (canRunGame() ? natureFilesFor(slug, {')
        ->and($page)->toMatch('/onBeforeUnmount\(\(\) => \{\s*window\.clearTimeout\(lobbyWarmTimer\);\s*naturePrefetcher\?\.stop\(\);/')
        ->and(preg_replace('#/\*.*?\*/|//[^\n]*#s', '', (string) file_get_contents(resource_path('js/game/naturePrefetch.js'))))->not->toMatch('/\bimport\s*\(/')
        // Phones get the hero's touch line instead of the keyboard keys, and
        // it says when the gas is automatic (autoThrottleFor, W3.7).
        ->and($page)->toContain(':touch="isMobile"')
        ->and($page)->toContain(':auto-throttle="autoThrottleOn"')
        ->and($hero)->toContain('touch: { type: Boolean, default: false },')
        ->and($hero)->toContain('autoThrottle: { type: Boolean, default: false },')
        ->and($hero)->toContain('газта е автоматична')
        // A card warms on a mouse hover or a keyboard focus, never on a
        // finger scrolling past or on the tap that starts the same download.
        ->and($page)->not->toContain('@touchstart.passive="prefetchTrack(')
        ->and($page)->toContain('@pointerenter="prefetchOnHover($event, track.slug)"')
        ->and($page)->toContain('@focus="prefetchOnFocus($event, track.slug)"')
        ->and($page)->toMatch("/const prefetchOnHover = \(event, slug\) => \{\s*if \(event\?\.pointerType === 'mouse'\) \{/")
        ->and($page)->toContain("keyboard = event?.target?.matches?.(':focus-visible') === true;");

    // SSR: the first-run landing is decided on the client (onMounted), so
    // the server and the first client render agree on the order.
    $this->get('/game')->assertOk();
});

it('пистата престава да е „свободна“, щом страницата види прието време на нея', function () {
    $page = gamePageSource();

    // freeTracks is a page-load prop (cached on the server for minutes): a lap
    // accepted on this page — the player's own, or the guest lap restored after
    // registering — takes its track off the promise at once, so „Позиция №1“
    // never sits next to „…още е свободно“.
    expect($page)->toMatch('/const isFreeTrack = \(track\) => Boolean\(track\)\s*&& props\.freeTracks\.includes\(track\.slug\)\s*&& !claimedTracks\.value\.includes\(track\.slug\);/')
        ->and($page)->toMatch("/sessionTracker\.record\('lap_submitted', \{ save_status: 'pending' \}, recordedAttempt\);\s*(?:\/\/[^\n]*\n\s*)*claimFreeTrack\(submittedSlug\);\s*if \(selectedTrack\.value\?\.slug !== submittedSlug\) \{/")
        ->and($page)->toMatch("/for \(const \{ run, data \} of outcome\.saved\.filter\(\(\{ run: \{ kind \} \}\) => kind === 'lap'\)\) \{\s*claimFreeTrack\(run\.track\);/")
        // Both the lobby hero and the pre-start read the same check.
        ->and($page)->toContain(':guest-promise="freeTrackPromise(featuredTrack)"')
        ->and($page)->toContain('<p v-if="freeTrackPromise(selectedTrack)"')
        ->and(substr_count($page, 'props.freeTracks'))->toBe(1);
});

it('резултатът се споделя с линк, който винаги може да се копира — и без window.prompt', function () {
    $page = gamePageSource();
    $bar = (string) file_get_contents(resource_path('js/Components/Game/GameShareBar.vue'));

    expect($bar)->toContain('Копирай линка')
        ->and($bar)->toContain('Линкът е копиран')
        ->and($bar)->toContain('Копирай линка оттук:')
        ->and($bar)->toContain('readonly')
        // The field is scrolled into view: in the result's scroll area on a
        // phone held sideways it would otherwise sit below the fold.
        ->and($bar)->toContain("input?.scrollIntoView?.({ block: 'nearest' });")
        ->and($bar)->not->toContain('window.prompt')
        ->and($bar)->toContain("from '@/game/shareLinks.js'")
        // The leaderboard's duel links: the same tagged link, and a read-only
        // field instead of prompt(), which in-app browsers block.
        ->and($page)->not->toContain('window.prompt')
        ->and($page)->toContain("shareUrl({ origin: window.location.origin, slug, kind: 'lap', rivalUserId: userId })")
        ->and(substr_count($page, 'data-duel-link-input'))->toBe(3)
        // The images load only when asked for.
        ->and($bar)->toContain("await import('@/game/shareCard.js')")
        ->and($bar)->toContain("'padok-igra-story.png'")
        ->and($bar)->toContain("'padok-igra.png'")
        // The solo result (with the invalid close-out) and the podium.
        ->and(substr_count($page, '<GameShareBar'))->toBe(2)
        ->and($page)->toContain('@shared="onShared"')
        // A duel link only for a valid lap with a ghost (never on the invalid
        // close-out, whatever the player's PB); a race link only after the
        // server accepted the race.
        ->and($page)->toMatch('/const shareRivalId = computed\(\(\) => \(result\.value\?\.valid === true && authUser\.value\s*&& \(resultMeta\.value \|\| userBests\.value\.lap_ms !== null\)/')
        ->and($page)->toContain('(authUser.value && raceMeta.value ? authUser.value.id : null)')
        // The Story card is drawn before the tap where files can be shared,
        // so navigator.share() runs inside the click (iOS Safari's activation).
        ->and($bar)->toContain('const ready = storyReady?.key === key ? storyReady.blob : null;')
        ->and($bar)->toContain('const blob = ready ?? await renderStory(data, key);')
        // Drawn ahead only on WebKit (iOS, Safari) and never under Data Saver;
        // elsewhere the press starts it (share-links-selftest pins the rule).
        ->and($bar)->toMatch('/const warmStory = \(\) => \{.*?if \(!props\.images \|\| !shouldWarmStory\(navigator\)\) \{/s')
        ->and($bar)->toContain('@pointerdown="primeStory"')
        ->and($bar)->toContain('onMounted(warmStory);')
        ->and($bar)->toMatch('/const deliverFile = async \(blob, filename\) => \{\s*const file = [^\n]*\n\s*if \(file && navigator\.canShare\?\.\(\{ files: \[file\] \}\)\) \{\s*try \{\s*await navigator\.share\(\{ files: \[file\] \}\);/')
        // A download the page cannot confirm says so, visibly.
        ->and($bar)->toContain('Картинката е свалена — ако не я виждаш, отвори страницата в браузъра.')
        ->and($bar)->toContain('<p v-if="notice"')
        // Label in name: the Story button's accessible name is its visible text.
        ->and($bar)->not->toContain('aria-label="Картинка за Story')
        // Invalid lap: the reason and „↻ Опитай пак“ first.
        ->and($page)->toContain("{{ result.valid ? 'Финал' : 'Невалидна обиколка' }}")
        ->and($page)->toContain("{{ result.valid ? 'Нова обиколка' : '↻ Опитай пак' }}")
        // Each share, the first sector and a finished lap count once per track;
        // the progress kinds only for guests (a signed-in run has its telemetry).
        // Step 7 W4.18 (PAGE): a Story counts as a share and a Story; replay,
        // photo, Story and clip count for everyone, each clip outcome once.
        ->and($page)->toMatch("/const onShared = \(method\) => \{\s*recordVisitOnce\('share'\);\s*if \(method === 'story'\) \{\s*recordVisitOnce\('story'\);\s*\}\s*\};/")
        ->and($page)->toContain("recordVisitOnce('sector1');")
        ->and($page)->toContain("recordVisitOnce('lap');")
        ->and($page)->toContain("if (!slug || (authUser.value && (kind === 'sector1' || kind === 'lap'))) {")
        ->and($page)->toContain('const key = `${kind}:${data?.outcome}:${slug}`;');
});

it('кадърът за реклама е само за админи и крие целия HUD', function () {
    $page = gamePageSource();
    $panel = (string) file_get_contents(resource_path('js/Components/Game/GameCapturePanel.vue'));

    preg_match('/const onCaptureKeydown = \(event\) => \{(.*?)\n\};/s', $page, $keys);
    preg_match('/const layoutCapture = async \(\) => \{(.*?)\n\};/s', $page, $layout);
    preg_match('/const exitCapture = \(\) => \{(.*?)\n\};/s', $page, $exit);

    expect($page)->toContain('const captureAllowed = computed(() => authUser.value?.is_admin === true && !isMobile.value);')
        ->and($page)->toMatch('/v-if="captureAllowed"[^>]*title="Кадър за реклама \(K\)"/s')
        ->and($keys[1] ?? '')->toContain('if (!captureAllowed.value')
        ->and($keys[1] ?? '')->toContain("event.code === 'KeyK'")
        ->and($keys[1] ?? '')->toContain("event.code === 'KeyG'")
        // Every HUD layer and the toolbar step aside; the canvas takes the box.
        ->and($page)->toContain('<div v-show="!capture" class="game-hud"')
        ->and($page)->toContain('<div v-show="!capture" class="game-toolbar')
        ->and($page)->toContain(':style="captureCanvasStyle"')
        // No governor mid-shot, and the preset comes back on exit.
        ->and($page)->toMatch('/const captureQualityPatch = \(instance\) => \{.*?adaptive: false,/s')
        ->and($page)->toMatch('/const exitCapture = \(\) => \{.*?applyQuality\(\);/s')
        // The resolution governor lowers renderScale even with adaptive off:
        // the page pins it before the capture DPR and lets go on exit.
        ->and($layout[1] ?? '')->toMatch('/instance\.setResolutionPinned\?\.\(true\);\s*applyQuality\(instance\);/')
        ->and($exit[1] ?? '')->toMatch('/game\.value\?\.setResolutionPinned\?\.\(false\);\s*applyQuality\(\);/')
        // Admin-only code is not in the page chunk every phone downloads.
        ->and($page)->toContain('const GameCapturePanel = defineAsyncComponent(loadCapturePanel);')
        ->and($page)->toContain("import('@/game/creativeCapture.js')")
        ->and($page)->not->toMatch("~^import [^;]*from '@/game/creativeCapture\.js';~m")
        ->and($page)->not->toContain('import GameCapturePanel from')
        ->and($page)->toMatch('/if \(captureAllowed\.value\) \{\s*void loadCaptureKit\(\);\s*\}/')
        ->and($panel)->toContain('Помощни линии')
        ->and($panel)->toContain('Изход (K)')
        ->and($panel)->toContain('Изключи линиите за OBS.');
});

it('страницата не внася модули само за играта и не пише стари имена', function () {
    $files = [
        'Pages/Game/Index.vue',
        'Components/Game/GameLobbyHero.vue',
        'Components/Game/GameShareBar.vue',
        'Components/Game/GameCapturePanel.vue',
        'Components/Game/GameCoachHint.vue',
        'Components/Game/GameTrackCard.vue',
        'Components/Game/GameSeasonChip.vue',
        'Components/Game/GameSteerIcon.vue',
        'Components/Game/GameBoardTargetRow.vue',
        'Components/Game/GameBoardEmpty.vue',
        'Components/Game/GamePredictionLine.vue',
        'Components/Game/GameHotlapToast.vue',
        'Components/Game/GameReactionReadout.vue',
        'Components/Game/GameLiteOffer.vue',
        'Components/Game/GameResultDialog.vue',
        'Components/Game/GamePodiumDialog.vue',
        'Components/Game/GamePrestartSettings.vue',
        'Components/Game/GamePauseSheet.vue',
        'Components/Game/GameStage.vue',
        'Components/Game/GameDriveNotes.vue',
    ];

    foreach ($files as $file) {
        $source = (string) file_get_contents(resource_path('js/'.$file));

        // brakeCue/ghostSectors belong to the Game chunk; carModel.js would
        // pull three.js into the page.
        expect(preg_match("~(?:from\\s*|import\\s*\\(\\s*)['\"][^'\"]*/(?:brakeCue|ghostSectors|carModel)\\.js['\"]~", $source))
            ->toBe(0, "{$file} imports a Game-only module")
            ->and($source)->not->toContain('hronometar')
            ->and($source)->not->toContain('Хронометър')
            ->and($source)->not->toContain('Симулатор');
    }

    $page = gamePageSource();

    // The title comes from the route's SEO (ApplyRouteSeo), once.
    expect($page)->not->toContain('<Head')
        ->and($page)->not->toMatch('/import \{[^}]*\bHead\b[^}]*\} from \'@inertiajs\/vue3\'/')
        ->and($page)->toContain("'padok-igra.jpg'")
        ->and($page)->toContain("'padok-igra.webm'")
        // v4 track limits: +5 s only for a cut (or a hit from behind): the
        // lobby, the full pre-start and the compact first-run pre-start.
        ->and(substr_count($page, 'за всеки срязан завой и за удар отзад'))->toBe(3)
        ->and($page)->not->toContain('за всяко излизане от пистата')
        ->and($page)->toContain('Невалидна — срязан завой');
});

it('текстовете около карането казват пистата с българското ѝ име', function () {
    $page = gamePageSource();
    $hero = (string) file_get_contents(resource_path('js/Components/Game/GameLobbyHero.vue'));

    // The result, the podium and the pause menu use trackNames (as the
    // pre-start and the shares do), never the catalogue's Latin name.
    expect($page)->not->toContain('{{ selectedTrack?.name }}')
        ->and($page)->not->toContain('{{ selectedTrack.name }}')
        ->and($page)->toContain('{{ trackNameBg(selectedTrack) }} · квалификационна обиколка')
        ->and($page)->toContain('{{ trackNameBg(selectedTrack) }} · {{ raceBoardLabel(podiumRace) }}')
        ->and($page)->toContain(':track-name="trackNameBg(featuredTrack)"')
        ->and($hero)->toContain('trackName: { type: String, default: \'\' },')
        ->and($hero)->toContain('`Карай сега на ${trackName || track.name}`');
});

it('съветът на първото каране се чете от екранния четец — регионът е там преди текста', function () {
    $hint = (string) file_get_contents(resource_path('js/Components/Game/GameCoachHint.vue'));

    // A live region inserted already filled is often not announced: the
    // region is the persistent root, only the text inside it comes and goes.
    expect($hint)->toMatch('/<template>\s*<div role="status" aria-live="polite"[^>]*>\s*<Transition name="coach-hint">\s*<p\s+v-if="text"/')
        ->and(substr_count($hint, 'role="status"'))->toBe(1);
});

it('лобито нарича продукта „Игра“, не „Симулатор“', function () {
    $hero = (string) file_get_contents(resource_path('js/Components/Game/GameLobbyHero.vue'));

    expect($hero)->not->toContain('Симулатор')
        ->and($hero)->toContain('<span class="text-zinc-400">Игра</span>');
});

it('„Нова обиколка“ не се свива до две букви на ред в тесния резултат', function () {
    $result = gamePageFile('Components/Game/GameResultDialog.vue');

    // The row of actions wraps before a button gives up its label
    // (result-dialog-selftest adds the buttons' widths up).
    expect($result)->toMatch('/<div class="flex shrink-0 flex-wrap gap-2 [^"]*">/')
        ->and($result)->toMatch('/<button\s+ref="resultCta"\s+type="button"\s+class="min-h-11 whitespace-nowrap [^"]*"/');
});

it('клавиатурата след рекорд пуска нова обиколка, не споделяне', function () {
    $result = gamePageFile('Components/Game/GameResultDialog.vue');

    // The dialog's first focus (resultCta) is one button in every state, „Нова
    // обиколка“ (an invalid lap: „↻ Опитай пак“): Enter keeps meaning „again“.
    expect(substr_count($result, 'ref="resultCta"'))->toBe(1)
        ->and($result)->toMatch('/<button\s+ref="resultCta"[^>]*@click="newLap"\s*>\s*\{\{ result\.valid \? \'Нова обиколка\' : \'↻ Опитай пак\' \}\}/');
});

it('гостът с валидна обиколка вижда „Регистрирай се и запази времето“ като основен бутон', function () {
    $page = gamePageSource();

    // The funnel's key step leads the footer (on a phone held sideways the
    // body's save box is below the fold); „Нова обиколка“ steps back and keeps
    // the first focus, as after a signed-in PB.
    expect($page)->toContain('const resultGuestLead = computed(() => result.value?.valid === true && authUser.value === null);')
        ->and($page)->toMatch('/<a\s*v-if="resultGuestLead"\s*:href="route\(\'register\', \{ src: \'game\' \}\)"\s*class="[^"]*bg-\[#e10600\][^"]*"\s*>\s*\{\{ guestSaveKept \? \'Регистрирай се и запази времето\' : \'Регистрирай се\' \}\}\s*<\/a>/')
        // The box keeps the promise and the way in for an existing profile.
        ->and($page)->toMatch('/Вече имаш профил\?\s*<a\s*href="\/game\/save-lap"/')
        // The guest's place on the board sits with the time, on the first screen.
        ->and($page)->toMatch('/<template v-if="!authUser && guestPreview">.*?<p\s+v-if="guestPreview\.purple_lap && resultThinBoard"/s');
});

it('първата минута: подсказките не закриват колата и казват истината', function () {
    $page = gamePageSource();

    // A phone's hint sits in the steering row, between the thumbs (step 7
    // W1.13): in the upper half it covered the live delta and the minimap; a
    // desktop's stays above the pedals.
    expect($page)->toContain('<div v-if="!capture && !isMobile" class="pointer-events-none absolute inset-x-0 bottom-28 z-20 px-4">')
        // On the steering row's bottom line, not centred in it: centred, the box
        // began where the W1.1 chase camera puts the rear tyres (W1 lens).
        ->and($page)->toMatch('/<GameCoachHint\s+class="min-w-0 flex-1"\s+compact\s/')
        ->and($page)->not->toContain('centralSignalsShown')
        ->and($page)->not->toContain("'bottom-[30%]'")
        // Under the 3-2-1 the recover hint is drawn in the overlay, under the
        // count; the slot keeps announcing it.
        ->and($page)->toContain('<GameCoachHint :text="coachHint?.text ?? \'\'" :screen-reader-only="recoverHintInOverlay" />')
        ->and($page)->toMatch('/<p\s*v-if="recoverHintInOverlay"[^>]*>\s*<span[^>]*>Съвет<\/span>\{\{ coachHint\.text \}\}/')
        // The triggers come from firstRun.js (the run-up's braking hint, the
        // throttle hint once the automatic throttle has switched itself off).
        ->and($page)->toContain('const hintMask = computed(() => hintTriggers(telemetry.value, { manualThrottleNew: manualThrottleNew.value }));')
        // Getting stuck right after leaving the track: the recover hint
        // replaces the limits hint instead of waiting behind it.
        ->and($page)->toContain('HINT_ORDER.indexOf(hint.id) >= HINT_ORDER.indexOf(coachHint.value.id)')
        ->and($page)->toContain('manualThrottleNew: manualThrottleNew.value,')
        // The gold ghost is Чичо Падок everywhere; the solo run-up is not a lap;
        // a valid solo lap has no warning dots (one cut voids it at once).
        ->and($page)->toContain("return dot.t === 2 ? OFFICIAL_GHOST_NAME : 'личния дух';")
        ->and($page)->toContain("return t.started ? 'Квалификационна обиколка' : 'Към старта';")
        ->and($page)->not->toContain('Загряваща обиколка')
        ->and($page)->not->toContain('>Срязвания<')
        ->and($page)->toContain("runup: 'Невалидна — обърна преди старта',")
        // A duel link says whom the player races before „Карай“.
        ->and($page)->toContain('? `Дуел с ${rivalInfo.name} · тръгваш от последната права`')
        ->and($page)->toContain('? `бий ${rivalInfo.name} — ${formatMs(rivalInfo.lapMs)}.`');

    expect((string) file_get_contents(resource_path('js/game/Game.js')))
        ->toContain('invalidReason: sim.lapValid ? null : (sim.invalidation?.reason ?? null),');
});

it('стъпка 6 r2: „Без мигащи ефекти“ и на телефона, лентата не пречи на светлините и радиото, зареждането казва какво прави', function () {
    $page = gamePageSource();

    // One icon toggle in the toolbar's top row on both devices: phones have no
    // quick-settings strip and no pause menu; on desktop the word in the strip
    // widened it by 98 px under the start lights and the radio toasts.
    expect(substr_count($page, 'aria-label="Без мигащи ефекти"'))->toBe(1)
        ->and(substr_count($page, '@click="setFlickerSafe(!flickerSafeValue)"'))->toBe(1)
        ->and($page)->toContain(":class=\"[isMobile ? 'min-h-11 min-w-11 px-2' : 'px-2.5 py-2', flickerSafeValue ? 'text-white ring-1 ring-white/40' : 'text-zinc-300 hover:text-white']\"")
        ->and($page)->not->toContain('Без мигане')
        // Desktop: the lights hang below the toolbar's quick-settings row, and the
        // signals' column begins there too (W7.7's test has the rest).
        ->and($page)->toContain(":class=\"isMobile ? 'top-24' : 'top-[7.5rem]'\"")
        // Phones cast no foliage shadow: their hint promises none. Step 7 W3a
        // (G7, by property): one hint for its four readers, rescue = the rescue
        // look (safeGraphics), phone = lowPower. The rescue and phone heads name
        // no shadows, kerbs only off the rescue look (on phones with the new
        // graphics only), the other clauses name neither, the replay clause
        // names the TV replay, the lens clause comes only where the lens toggle
        // shows. The toggle shows with or without visualsV2; the rescue look
        // counts as no composer, so its hint has no lens clause (LD-A42).
        ->and($page)->toMatch('/const flickerSafeHint = computed\(\(\) => \{\s*const rescue = safeGraphics\.value;\s*const phone = lowPower\.value;\s*let head = \'(?:(?!сенки|бордюри)[^\'])+\';\s*if \(!rescue && !phone\) \{\s*head = \'[^\']+\';\s*\} else if \(!rescue && visualsV2\.value\) \{\s*head = \'(?:(?!сенки)[^\'])+\';\s*\}\s*const clauses = \[head, /u')
        ->and($page)->toMatch('/const flickerSafeHint = computed\(\(\) => \{[^`]*?\}\s*const clauses = \[head, \'(?:(?!сенки|бордюри)[^\'])+\', \'(?:(?!сенки|бордюри)[^\'])*ТВ повторението(?:(?!сенки|бордюри)[^\'])*\'\];\s*if \(lensFlareShown\.value\) \{\s*clauses\.push\(\'(?:(?!сенки|бордюри)[^\'])+\'\);\s*\}\s*return `\$\{clauses\.join\(\'; \'\)\}\.`;\s*\}\);/u')
        ->and($page)->toMatch('/const flickerSafeShown = computed\(\(\) => (?:(?!visualsV2)[^;])*gameApi\.value\.flickerSafe(?:(?!visualsV2)[^;])*\);/')
        ->and($page)->toMatch('/const composerOff = computed\(\(\) => [^;]*\|\| safeGraphics\.value[^;]*\);/')
        // The shader warm-up after the bytes: a phase label, not 99 %. Step 7 W5.3: one bar for both, moved by
        // its transform (the compositor keeps it moving while a phase holds the main thread), forward only.
        ->and($page)->toContain('const loadBar = shallowRef(LOAD_BAR_START);')
        ->and($page)->toMatch('/onProgress: \(event\) => \{\s*if \(loadRun === gameLoadRun\) \{\s*loadBar\.value = advanceLoadBar\(loadBar\.value, event\);\s*markLoadProgress\(loadRun\);/')
        ->and($page)->toContain("{{ loadBar.indeterminate ? 'Подготвяме графиката…' : `Зареждане… \${Math.round(loadBar.scale * 100)}%` }}")
        ->and($page)->toMatch('/class="h-full origin-left rounded-full transition-all duration-200"\s*:class="loadBar\.indeterminate \? \'[^\']* motion-safe:animate-pulse\' : \'[^\']*\'"\s*:style="\{ transform: `scaleX\(\$\{loadBar\.scale\}\)` \}"/');

    // The wheel's shift lights turn steady under „Без мигащи ефекти“ too, not only
    // under the OS preference (cockpit-display-selftest pins the rest).
    expect((string) file_get_contents(resource_path('js/game/Game.js')))
        ->toContain('this.cockpitTelemetry.reducedMotion = this.reducedMotion || this.flickerSafeSetting === true;');
});

it('стъпка 7 W1.10: телефонът завива с една зона, накланянето чете гравитацията, без емоджи бутони', function () {
    $page = gamePageSource();
    $pad = (string) file_get_contents(resource_path('js/Components/Game/GameSteerPad.vue'));
    $shareBar = (string) file_get_contents(resource_path('js/Components/Game/GameShareBar.vue'));

    // One captured steering zone instead of two captured arrow buttons: a
    // thumb rolled across the centre switches sides (touch-controls-selftest
    // pins the halves and the centre band).
    expect($page)->toContain('<GameSteerPad')
        ->and($page)->toContain('@move="moveSteer"')
        ->and($page)->toContain("touchControls.hold('steer', pointerId, pointerType, steer);")
        ->and($page)->not->toContain('data-touch-control="left"')
        ->and($page)->not->toContain('data-touch-control="right"')
        ->and($pad)->toContain('data-touch-control="steer"')
        ->and($pad)->toContain('setPointerCapture(event.pointerId)')
        // Tilt from the gravity vector (tilt-steer-selftest pins the maths;
        // the sign flag lives there).
        ->and($page)->toContain("import { createTiltSteer } from '@/game/tiltSteer.js';")
        ->and($page)->toContain('const steer = tiltSteer.read(event.beta, event.gamma, forcedLandscape.value ? 90 : orientationAngle(), event.timeStamp);')
        // The centre is a grip settled near the stage's level, never the portrait
        // pose „Карай“ is tapped in (W1 lens; tilt-steer-selftest pins the rule).
        ->and((string) file_get_contents(resource_path('js/game/tiltSteer.js')))->toContain('export const TILT_NEUTRAL_MAX_DEG = 30;')
        // With tilt on, the pause sheet is the way back to the steering zone.
        ->and(gamePageFile('Components/Game/GamePauseSheet.vue'))->toContain("v-if=\"isMobile && controlMode === 'tilt'\"")
        ->and(gamePageFile('Components/Game/GamePauseSheet.vue'))->toContain("@click=\"selectControlMode('buttons')\"")
        ->and($page)->not->toContain('TILT_INVERT')
        // Line icons, not emoji, on the controls; the muted slider reads 0.
        ->and($page)->not->toMatch('/[◀▶🔇🔊🎥📷📺📤]/u')
        ->and($page)->toContain(':value="settings.muted ? 0 : (settings.volume ?? 0.8)"')
        // „Сподели“ draws GameIcon's share arrow inline: the bar loads with
        // the lazy result and must not import what the page chunk holds.
        ->and($shareBar)->not->toMatch('/📤/u');

    // Every game component that draws an icon imports it: an unimported
    // <GameIcon> builds fine and renders nothing, with only a console warning.
    $components = array_merge(
        glob(resource_path('js/Pages/Game/*.vue')) ?: [],
        glob(resource_path('js/Components/Game/*.vue')) ?: [],
    );
    foreach ($components as $file) {
        $source = (string) file_get_contents($file);
        if (str_contains($source, '<GameIcon')) {
            // The page's lazy parts take it from the page instead (provide): a
            // static import there would fold the page out of the Vite manifest.
            expect(str_contains($source, "import GameIcon from '@/Components/Game/icons/GameIcon.vue';")
                || preg_match("/const \{[^}]*\bGameIcon,[^}]*\} = inject\('padok-game-page'\);/s", $source) === 1)
                ->toBeTrue(basename($file).' draws <GameIcon> without importing it');
        }
    }
});

it('стъпка 7 W1: резултатът, подиумът, настройките и паузата са свои чънкове и не внасят модул от страницата', function () {
    $index = gamePageFile('Pages/Game/Index.vue');

    // Critic C3: the page chunk the lobby waits for no longer carries them.
    // The settings load with the Game chunk, the rest from the first „Карай“;
    // a chunk that failed shows the fallback (the time and the way on).
    expect($index)->toContain("const loadPrestartSettings = () => import('@/Components/Game/GamePrestartSettings.vue');")
        ->and($index)->toContain("const GameResultDialog = lazyDialog(() => import('@/Components/Game/GameResultDialog.vue'), 'result');")
        ->and($index)->toContain("const GamePodiumDialog = lazyDialog(() => import('@/Components/Game/GamePodiumDialog.vue'), 'podium');")
        // The pause sheet can be wanted before its chunk lands: the stand-in shows meanwhile.
        ->and($index)->toContain("loader: () => import('@/Components/Game/GamePauseSheet.vue'),")
        ->and($index)->toContain("loadingComponent: () => lazyFallback('pause'),")
        ->and($index)->toContain('errorComponent: () => lazyFallback(kind)')
        ->and($index)->not->toMatch('/^import Game(ResultDialog|PodiumDialog|PrestartSettings|PauseSheet|ShareBar) from/m')
        ->and($index)->toMatch('/const startGame = async .*?loadPrestartSettings\(\)\.catch\(\(\) => \{\}\);/s')
        ->and($index)->toMatch('/const beginLap = \(\) => \{.*?lazyPartsWanted\.value = true;.*?instance\.start\(\);/s')
        ->and(gamePageFile('Components/Game/GameResultDialog.vue'))->toContain("const LapAnalysis = defineAsyncComponent(() => import('@/Pages/Game/LapAnalysis.vue'));");

    // A lazy part that statically imports a module the page chunk holds makes
    // Rollup fold the page into a shared `_Index` chunk: it drops out of the
    // Vite manifest and /game answers 500 (the manualChunks story above). They
    // take such things from the page (provide: GameIcon) or load them lazily
    // (shareLinks.js); a module with a manualChunks rule of its own is fine.
    $config = (string) file_get_contents(base_path('vite.config.js'));
    $page = gamePageStaticModules(['Pages/Game/Index.vue']);
    foreach (['GameResultDialog', 'GamePodiumDialog', 'GamePrestartSettings', 'GamePauseSheet'] as $part) {
        $shared = array_values(array_filter(
            array_intersect(gamePageStaticModules(["Components/Game/{$part}.vue"]), $page),
            fn (string $module): bool => preg_match('~([\'"`])(?:[^\'"`\n]*/)?'.preg_quote(basename($module), '~').'\1~', $config) !== 1,
        ));
        expect($shared)->toBe([], "{$part} statically imports the page chunk's ".implode(', ', $shared));
    }
});

it('стъпка 7 W1: пауза за всяко устройство, двоен тап при загуба, задържан R в състезание', function () {
    $page = gamePageSource();
    $sheet = gamePageFile('Components/Game/GamePauseSheet.vue');

    // W1.11 (ux-01): the page holds the pause on an interruption, and only
    // „Продължи“ lifts it, after a 3-2-1 with the sim still paused.
    expect($page)->toContain("window.addEventListener('blur', onInterruption);")
        ->and($page)->toContain("document.addEventListener('visibilitychange', onInterruption);")
        ->and($page)->toMatch('/const holdPause = \(reason\) => \{.*?game\.value\.setPauseHold\(true\);/s')
        ->and($page)->toMatch('/const resumeDriving = \(backToImmersive\) => \{.*?resumeCount\.value = RESUME_COUNT_FROM;.*?game\.value\?\.setPauseHold\?\.\(false\);/s')
        ->and($page)->toContain('const RESUME_COUNT_FROM = 3;')
        // A phone that lost fullscreen to another app gets it back from the tap; tilt recentres.
        ->and($page)->toMatch('/const resumeDriving = \(backToImmersive\) => \{.*?if \(!document\.fullscreenElement\) \{\s*requestMobileLandscape\(\);\s*\}.*?tiltSteer\.recenter\(\);.*?pauseHeld\.value = false;/s')
        // Phones: ⏸ in the place of ×; desktops: P anywhere, Esc in the window.
        ->and($page)->toMatch('/aria-label="Пауза"\s*:disabled="replaying"\s*@click="holdPause\(\'user\'\)"/')
        ->and($page)->toContain("const pauseKey = event.code === 'KeyP' || (event.key === 'Escape' && !immersive.value);")
        ->and($sheet)->toContain('@click="resumeDriving(true)"')
        ->and($sheet)->toContain("v-if=\"pauseReason === 'fullscreen'\"")
        ->and($sheet)->toContain("@click=\"confirmAction('restart')\"")
        ->and($sheet)->toContain("@click=\"confirmAction('quit')\"")
        ->and($sheet)->toContain('Трасе © OpenStreetMap contributors · височини OpenTopoData')
        // The camera and sound buttons say what a tap does, as the toolbar does (W1 lens).
        ->and($sheet)->toContain("{{ settings.camera === 'onboard' ? 'Камера отзад' : 'Камера от кокпита' }}")
        ->and($sheet)->toContain("{{ settings.muted ? 'Пусни звука' : 'Заглуши звука' }}")
        // ux-03: two taps while there is something to lose; R held in a race.
        ->and($page)->toContain('const LAP_WORTH_KEEPING_S = 15;')
        ->and($page)->toContain('const ARMED_MS = 3000;')
        ->and($page)->toContain("@click=\"confirmAction('restart')\"")
        ->and($page)->toContain('const RACE_RESTART_HOLD_MS = 600;')
        ->and($page)->toContain("window.addEventListener('keydown', onRaceRestartKey, true);")
        // The iOS motion prompt right after „Карай“ is not an interruption.
        ->and($page)->toMatch('/tiltPermissionPending = true;\s*let res;\s*try \{\s*res = await DeviceOrientationEvent\.requestPermission\(\);\s*\} finally \{\s*tiltPermissionPending = false;/');
});

it('стъпка 7 W1: състезанието брои от обиколка 1, резултатите са честни, клипът се споделя с нов тап', function () {
    $page = gamePageSource();
    $result = gamePageFile('Components/Game/GameResultDialog.vue');
    $podium = gamePageFile('Components/Game/GamePodiumDialog.vue');

    // W1.12 (ux-02): lap 1 from lights out; its untimed lap shows the gaps from
    // the tower; under the lights no validity line; no L chip on a phone.
    expect($page)->toContain('return `Обиколка ${Math.min(Math.max(t.raceLap, 1), t.raceTotalLaps)}/${t.raceTotalLaps}`;')
        ->and($page)->toContain('const raceLapOne = computed(() => telemetry.value.raceTotalLaps > 0 && !telemetry.value.started && launchLights.value === null);')
        ->and($page)->toContain('{{ raceGaps ?? \'—\' }}')
        ->and($page)->toContain('<template v-if="launchLights === null">')
        ->and($page)->toContain('<div v-if="!isMobile" class="flex items-center rounded-lg bg-black/55 px-2.5 font-display text-sm font-bold tabular-nums text-zinc-200 backdrop-blur-sm">')
        // W1.13: a thin board's first place is said as it is, purple only under Цел.
        ->and($page)->toContain('const THIN_BOARD_OTHERS = 3;')
        ->and($page)->toContain("return resultFirstOnThinBoard.value ? 'none' : 'purple';")
        // From lap 2 the lap's own target is the personal best (the first valid lap
        // displaces the official ghost): Цел is kept per track and compared instead.
        ->and($page)->toContain("if (slug && next?.kind === 'official' && Number.isFinite(next.lapMs)) {")
        ->and($page)->toContain('const goalMs = officialTargetMs.value ?? resultTarget.value?.lapMs;')
        // „Газ: авто“ above the brake, so the phone hint keeps the whole slot.
        ->and($page)->toContain('<div class="relative flex items-end gap-2" role="group" aria-label="Педали">')
        ->and($result)->toContain('Първото време на пистата — запази го!')
        ->and($result)->toContain('<div v-if="isFirstPlace && !resultFirstOnThinBoard"')
        // W1 lens: „the track's first time“ only on an empty board with no earlier
        // time of the player's own; ahead of 1–2 others, the fastest of them (the
        // signed-in pill: the record); past only his own earlier time, a PB.
        ->and($page)->toMatch("/const resultThinFirst = computed\(\(\) => \{.*?if \(resultBoardOthers\.value > 0\) \{\s*return 'fastest';\s*\}\s*return authUser\.value && resultReference\.value\.pb !== null \? 'pb' : 'first';/s")
        ->and($result)->toContain("resultThinFirst === 'fastest' ? `Най-бързото от \${resultBoardOthers + 1} времена — запази го!` : 'Първото време на пистата — запази го!'")
        ->and($result)->toContain("v-if=\"resultMeta.purple_lap && resultThinFirst !== 'pb'\"")
        ->and($result)->toContain("resultThinFirst === 'first' ? 'Първото време на пистата!' : 'Рекорд на пистата!'")
        // Side by side the race gap has no sign („П4 −0,0“).
        ->and($page)->toContain("const signedGap = (seconds, sign = 1) => bgGap(sign * Math.max(0, seconds) * 1000, 1).replace('±', '');")
        // ux-07: the guest's podium leads with signing up; one red button.
        ->and($podium)->toContain('Регистрирай се и запази състезанието')
        ->and($podium)->toContain('{{ podiumGapLine }}')
        ->and($podium)->not->toContain('Запази състезанието')
        // W1.14: the clip waits for a fresh tap; a refused share downloads; the
        // replay can be muted; no attract demo on a phone.
        ->and($page)->toContain('@click="clipBlob ? shareClip() : recordClip()"')
        ->and($page)->toContain("if (error?.name === 'AbortError') {")
        ->and($page)->toContain("showStageNote('Браузърът не записва клип.');")
        // MP4 first (clipRecorder.js), shared under its bare MIME type; an Android
        // in-app browser without Web Share is told the way to Chrome, not „свален“.
        ->and((string) file_get_contents(resource_path('js/game/clipRecorder.js')))->toContain("const CLIP_TYPES = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp9', 'video/webm'];")
        ->and($page)->toContain("const type = (blob.type || 'video/webm').split(';')[0];")
        ->and($page)->toContain("showStageNote('Клипът се сваля и споделя от Chrome.', 8000, true);")
        ->and($page)->toMatch("/if \(chromeIntentUrl\.value && !navigator\.canShare\) \{\s*showStageNote\('Снимката се сваля и споделя от Chrome\.', 8000, true\);\s*return;/")
        ->and($page)->toContain('v-if="stageNoteChrome && chromeIntentUrl"')
        ->and(substr_count($page, ':disabled="replaying"'))->toBe(3)
        ->and($page)->toMatch('/if \(!instance\.lowPower\) \{\s*instance\.startAttract\(\);\s*\}/')
        // …and in Game.js itself: a ghost that lands after the warm-up (official, or a
        // duel's) calls startAttract() too (PAGE-Game.js.md block 4).
        ->and((string) file_get_contents(resource_path('js/game/Game.js')))->toContain('if (this.lowPower || this.attractId !== null || this.running || this.disposed || !this.warmedUp) {')
        // W1.15: the pre-start's sound, applied before start().
        ->and($page)->toMatch('/instance\.sound\?\.setMuted\?\.\(settings\.value\.muted === true\);\s*instance\.start\(\);/')
        // W1.13 (ux-12, D7-10): a phone's short credit under the minimap; the
        // full line in the result, the podium and the pause sheet.
        ->and($page)->toContain('<div v-if="isMobile" class="pb-0.5 text-center text-[8px] leading-none text-white/45">© OpenStreetMap</div>')
        ->and($result)->toContain('Трасе © OpenStreetMap contributors · височини OpenTopoData')
        ->and($podium)->toContain('Трасе © OpenStreetMap contributors · височини OpenTopoData');
});

it('стъпка 7 W1: лобито подгрява тежките файлове след 3 s, телефонът вижда свой ред, вграден браузър получава Chrome', function () {
    $page = gamePageSource();

    // W1.16: the heavy files 3 s into the lobby, through lobbyPrefetch's
    // intent path (plain fetches; never import()); the URLs are the server's.
    expect($page)->toContain('const LOBBY_WARM_AFTER_MS = 3000;')
        ->and($page)->toContain('prefetchTrack(featuredTrack.value?.slug, { intent: true });')
        ->and($page)->toContain('carUrl: props.lobbyAssets?.car ?? null,')
        ->and($page)->toContain('canRunGame,')
        ->and($page)->toContain('<p v-if="isMobile" class="mt-8 text-sm text-zinc-500">')
        // D7-16: Android in-app browsers get „Отвори в Chrome“ (intent://).
        ->and($page)->toContain('package=com.android.chrome;S.browser_fallback_url=')
        ->and($page)->toContain('Отвори в Chrome →')
        // D7-19: a promo link's first run keeps its track, with the aids and a
        // word on a street circuit's walls.
        ->and($page)->toContain('&& circuitFor(selectedTrack.value.slug)?.streetWalls === true);')
        // No promise of a way out of a wall until W3.3 builds one (it adds the sentence).
        ->and($page)->toContain('Градска писта: стените са близо. Светне ли „СПИРАЙ“, спирай.')
        ->and($page)->not->toContain('връщаме те на пистата');
});

it('всеки модул, който страницата дели с чънка на играта, има свой чънк във vite', function () {
    // A module the page reaches statically (itself, its components and their
    // imports) that the lazy Game chunk reaches too folds the whole page into a
    // shared `_Index` chunk: the page drops out of the Vite manifest and
    // @vite() in app.blade.php answers /game with a 500. vite.config.js gives
    // each such module a chunk of its own (manualChunks). Only a build proves
    // the manifest; this pin keeps the rule list from falling behind the imports.
    $root = str_replace('\\', '/', (string) realpath(resource_path('js')));

    $resolve = function (string $from, string $specifier) use ($root): ?string {
        // Packages and asset URLs (?url, ?raw) are not first-party modules.
        if (str_contains($specifier, '?')) {
            return null;
        }
        if (str_starts_with($specifier, '@/')) {
            $base = $root.'/'.substr($specifier, 2);
        } elseif (str_starts_with($specifier, './') || str_starts_with($specifier, '../')) {
            $base = dirname($from).'/'.$specifier;
        } else {
            return null;
        }
        foreach ([$base, $base.'.js', $base.'.vue', $base.'/index.js'] as $candidate) {
            $real = realpath($candidate);
            if ($real !== false && is_file($real)) {
                $path = str_replace('\\', '/', $real);

                return str_starts_with($path, $root.'/') ? $path : null;
            }
        }

        return null;
    };

    // [static specifiers, dynamic import() specifiers] of a .js or .vue file.
    $importsOf = function (string $file): array {
        $source = (string) file_get_contents($file);
        if (str_ends_with($file, '.vue')) {
            preg_match_all('~<script\b[^>]*>(.*?)</script>~s', $source, $blocks);
            $source = implode("\n", $blocks[1]);
        }
        preg_match_all('~^\s*(?:import|export)\b[^;\'"`]*?\bfrom\s*([\'"])([^\'"]+)\1|^\s*import\s*([\'"])([^\'"]+)\3~m', $source, $static);
        preg_match_all('~\bimport\s*\(\s*([\'"])([^\'"]+)\1\s*\)~', $source, $dynamic);

        return [array_values(array_filter([...$static[2], ...$static[4]])), $dynamic[2]];
    };

    // Breadth-first over first-party imports; returns [reached, lazy entries].
    $walk = function (array $entries, bool $followDynamic) use ($resolve, $importsOf): array {
        $seen = [];
        $lazy = [];
        $queue = $entries;
        while ($queue !== []) {
            $file = array_shift($queue);
            if (isset($seen[$file])) {
                continue;
            }
            $seen[$file] = true;
            [$static, $dynamic] = $importsOf($file);
            foreach ($static as $specifier) {
                if (($next = $resolve($file, $specifier)) !== null) {
                    $queue[] = $next;
                }
            }
            foreach ($dynamic as $specifier) {
                $next = $resolve($file, $specifier);
                if ($next === null) {
                    continue;
                }
                if ($followDynamic) {
                    $queue[] = $next;
                } else {
                    $lazy[$next] = true;
                }
            }
        }

        return [array_keys($seen), array_keys($lazy)];
    };

    $relative = fn (array $paths): array => array_map(fn (string $path): string => substr($path, strlen($root) + 1), $paths);

    [$pageModules, $lazyEntries] = $walk([$root.'/Pages/Game/Index.vue'], false);
    [$gameModules] = $walk([$root.'/game/Game.js'], true);
    $pageModules = $relative($pageModules);
    $shared = array_values(array_intersect($pageModules, $relative($gameModules)));

    // The walk sees what the page really loads: the Game chunk lazily, never
    // statically (three.js would land in the page chunk), and the modules the
    // existing rules were made for.
    expect($relative($lazyEntries))->toContain('game/Game.js')
        ->and($pageModules)->not->toContain('game/Game.js')
        ->and($pageModules)->not->toContain('game/camera.js')
        ->and($shared)->toContain('game/device.js', 'game/circuits.js');

    // The rule must be code, not a comment: a string literal that is the file
    // name or ends in /<file name> ('resources/js/game/device.js', 'keyboard.js').
    $config = (string) preg_replace(
        ['~/\*.*?\*/~s', '~(^|[^:\'"])//[^\n]*~m'],
        ['', '$1'],
        (string) file_get_contents(base_path('vite.config.js')),
    );
    foreach ($shared as $module) {
        $literal = '~([\'"`])(?:[^\'"`\n]*/)?'.preg_quote(basename($module), '~').'\1~';

        expect(preg_match($literal, $config))->toBe(1, "vite.config.js has no manualChunks rule for {$module}");
    }
});

it('стъпка 7 W2.3: звукът и радиото са свои чънкове, а worklet-ът на двигателя се минифицира', function () {
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));
    $sound = (string) file_get_contents(resource_path('js/game/sound.js'));
    $radioVoice = (string) file_get_contents(resource_path('js/game/radioVoice.js'));
    $config = (string) file_get_contents(base_path('vite.config.js'));

    // The sound and the race radio's voice are chunks of their own: one
    // static import would fold them back into the Game chunk. Until the
    // sound arrives, and for good when it cannot load (a silent but working
    // game), createSoundStub answers; it makes the AudioContext inside the
    // „Карай“ gesture and hands it over (iOS), and engine-sound-selftest runs
    // it against the real sound. The radio loads with the first race grid.
    expect($game)->toContain("this.soundReady = import('./sound.js')")
        ->and($game)->toContain("import('./radioVoice.js')")
        ->and($game)->not->toContain("from './sound.js'")
        ->and($game)->not->toContain("from './radioVoice.js'")
        ->and($game)->toContain('function createSoundStub() {')
        ->and($game)->toMatch('/createRadioVoice\(\(\) => this\.sound,\s*\{\s*onMissingClip\b/')
        // Neither module imports anything, so neither chunk needs the Game
        // chunk back: SHIFT_RPM comes in as an option, and the worklet's
        // `?url` import stays in Game.js (GameLobbyAssets reads its entry).
        ->and($game)->toContain('shiftRpm: SHIFT_RPM')
        ->and($game)->toContain("import engineWorkletUrl from './engineWorklet.js?url';")
        ->and($sound)->not->toMatch('/^\s*import\b/m')
        ->and($radioVoice)->not->toMatch('/^\s*import\b/m')
        // The engine lab's four controls sit behind createEngineLab, for the
        // lab; the game takes createEngineSound alone (the build part checks
        // that none of them ships).
        ->and($sound)->toContain('export function createEngineLab(options) {')
        // The worklet is fetched at the first „Карай“: it ships minified.
        ->and($config)->toContain("import { workletMinify } from './scripts/game/worklet-minify.mjs';")
        ->and($config)->toContain('        workletMinify(),');

    // With a client build (GAME_BUILD_DIR as for the chunk ceilings).
    $buildDir = rtrim((string) (getenv('GAME_BUILD_DIR') ?: public_path('build')), '/\\');
    if (! is_file($buildDir.'/manifest.json')) {
        return;
    }
    $manifest = json_decode((string) file_get_contents($buildDir.'/manifest.json'), true, flags: JSON_THROW_ON_ERROR);
    $chunks = array_values(array_filter($manifest['resources/js/Pages/Game/Index.vue']['dynamicImports'] ?? [], fn (string $key): bool => (bool) preg_match('/^_Game-[\w-]+\.js$/', $key)));
    expect($chunks)->toHaveCount(1);
    $gameChunk = (string) file_get_contents($buildDir.'/'.$manifest[$chunks[0]]['file']);

    expect($manifest[$chunks[0]]['dynamicImports'] ?? [])->toContain('resources/js/game/sound.js', 'resources/js/game/radioVoice.js')
        ->and($manifest['resources/js/game/sound.js']['imports'] ?? [])->toBe([])
        ->and($manifest['resources/js/game/radioVoice.js']['imports'] ?? [])->toBe([])
        // The synthesis and the radio's clip loader are in those chunks only.
        ->and($gameChunk)->not->toContain('createPeriodicWave')
        ->and($gameChunk)->not->toContain('/game-audio/radio/');

    // The shipped sound chunk is the game's sound only. Rollup leaves
    // createEngineLab and the lab's four controls out because Game.js
    // destructures createEngineSound alone; the controls are object keys,
    // which minification keeps, so they would show here if they shipped.
    $soundChunk = (string) file_get_contents($buildDir.'/'.$manifest['resources/js/game/sound.js']['file']);
    expect($soundChunk)->toContain('createPeriodicWave')
        ->and($soundChunk)->not->toContain('createEngineLab')
        ->and($soundChunk)->not->toContain('setEngineModel')
        ->and($soundChunk)->not->toContain('engineInfo')
        ->and($soundChunk)->not->toContain('tuneEngine')
        ->and($soundChunk)->not->toContain('setHarvestLoad');

    // The manifest still names the worklet under its source path, as an
    // asset of the Game chunk (the lobby warm-up, GameLobbyAssetsTest), and
    // what ships is minified: under half its source, none of its comments.
    $workletFile = $manifest['resources/js/game/engineWorklet.js']['file'] ?? '';
    $worklet = (string) file_get_contents($buildDir.'/'.$workletFile);
    expect($manifest[$chunks[0]]['assets'] ?? [])->toContain($workletFile)
        ->and(strlen($worklet))->toBeLessThan(intdiv((int) filesize(resource_path('js/game/engineWorklet.js')), 2))
        ->and($worklet)->not->toContain('/**')
        ->and($worklet)->not->toMatch('/\p{Cyrillic}/u')
        ->and($worklet)->toContain('registerProcessor("padok-engine"');
});

it('началната страница не обявява състезателен уикенд в седмица от ротацията извън сезона', function () {
    $teaser = (string) file_get_contents(resource_path('js/Components/Homepage/GameTeaserWidget.vue'));

    // GameWeekPromo::current() sets kind 'rotation' and this_week true from
    // about 09.12 to the 2027 opener (GameOffSeasonRotationTest pins the
    // prop). The kind must win over this_week, or the heading says „уикенда".
    expect($teaser)->toContain("{{ teaser.kind === 'rotation' ? 'Пистата на седмицата' : teaser.this_week ? 'Пистата на уикенда' : 'Следващата писта' }}: {{ teaser.name }}")
        ->and($teaser)->toContain('Ф1 е в пауза, но при нас всяка седмица има нова писта.')
        ->and($teaser)->toContain("{{ teaser.kind === 'rotation' ? 'Игра · Зимна купа' : 'Игра' }}");
});

it('помощта при завиване е само за цифровото каране: бутони и клавиши, никога накланяне или геймпад', function () {
    $index = gamePageFile('Pages/Game/Index.vue');
    $settings = gamePageFile('Components/Game/GamePrestartSettings.vue');
    $game = gamePageFile('game/Game.js');

    // The setting: validated like autoThrottle, null = the device's default.
    expect($index)->toContain("case 'steerAssist':")
        ->and($index)->toMatch('/\bsteerAssist:\s*null,/')
        ->and($index)->toContain('const steerAssistOn = computed(() => settings.value.steerAssist ?? true);')
        // Tilt is analog: never shaped, whatever the setting.
        ->and($index)->toContain("const steerAssistActive = computed(() => steerAssistOn.value && !(isMobile.value && controlMode.value === 'tilt'));")
        // Into the running game (tilt falling back to buttons mid-run) and on every „Карай“.
        ->and($index)->toContain('watch(steerAssistActive, (active) => game.value?.setSteerAssist?.(active));')
        ->and($index)->toContain('instance.setSteerAssist?.(steerAssistActive.value);')
        // The page hands the setting to the lazy settings chunk, which binds the checkbox to it.
        ->and($index)->toMatch('/provide\(\'padok-game-page\', \{[^}]*\bsetSteerAssist, steerAssistOn,/')
        ->and($settings)->toMatch('/\bsetSteerAssist, steerAssistOn,\s*\} = inject\(\'padok-game-page\'\);/')
        // The checkbox itself: hidden in tilt mode, bound both ways, labelled.
        ->and($settings)->toMatch('/<label v-if="!isMobile \|\| controlMode !== \'tilt\'"[^>]*>\s*<input[^>]*:checked="steerAssistOn"\s*@change="setSteerAssist\(\$event\.target\.checked\)"\s*\/>\s*<span class="min-w-0">\s*<span class="block text-sm font-bold text-zinc-100">Помощ при завиване<\/span>/u')
        // Game: only the keys and the steering zone are shaped, with the car's sideways speed negated together
        // with the steer (the slide rule's counter-steer), and the stick writes after them.
        ->and($game)->toMatch('/this\.input\.steer = -\(this\.steerAssist \? this\.steerShaper\.shape\(merged, this\.sim\.state\.vForward, dt, steer !== 0 \? 0 : -this\.sim\.state\.vLateral\) : merged\);.*?readGamepad\(this\.input\);/s')
        ->and($game)->toContain('this.#readInput(dt);')
        // The automatic throttle goes through its policy (the brake, the lap-1 traffic lift) and still drives the run only.
        ->and($game)->toMatch('/const runOver = this\.#isRunOver\(\);\s*this\.input\.throttle = this\.autoThrottle && !runOver\s*\?\s*this\.autoThrottlePolicy\.throttle\(inputs\)/')
        // No wall-reverse hold while the brake cannot reverse a car from rest (auto-throttle-selftest pins the pair).
        // The lifts for stepped steering go with the assist: tilt and the assist off have no plan.
        ->and($game)->toContain('this.autoThrottlePlan = this.steerAssist ? speedPlanFor(this.track, LIFT_PLAN_PACE) : null;')
        ->and($game)->toContain('inputs.lift = needsLift(this.sim, this.autoThrottlePlan);')
        ->and($game)->not->toContain('createWallHold(');
});

it('първото каране казва къде е „Без мигащи ефекти“: указание, не обещание', function () {
    $page = gamePageFile('Pages/Game/Index.vue');

    // LD-A40 item 8 (AD l.2462–2463): one line where a first run meets the toggle (folded under ⚙), only where the
    // toggle exists, naming it by its label; it claims no safety, gives no medical advice and names no brand.
    preg_match('/<div v-if="compactPreStart" class="prestart-compact mt-5 space-y-4">(.*?)<!-- The full settings;/s', $page, $compact);
    preg_match('/<p v-if="flickerSafeShown"[^>]*>\s*([^<]+?)\s*<\/p>/u', $compact[1] ?? '', $notice);

    expect($notice[1] ?? '')->toContain('включи „Без мигащи ефекти“')
        ->and($notice[1] ?? '')->not->toMatch('/безопас|защит|гарант|епилеп|лекар|F1|Ф1/iu');
});

it('стъпка 7 W4.10 и W4.9: повторението има свой HUD — часовник, пауза и снимка, без уредите на пилота', function () {
    $page = gamePageFile('Pages/Game/Index.vue');

    // The label turns into the red „ПОВТОРЕНИЕ“ chip and the timer into the
    // replay's clock: the lap's time × the director's progress (its frames
    // are the lap's, line to line).
    expect($page)->toContain("{{ replaying ? 'ПОВТОРЕНИЕ' : timerLabel }}")
        ->and($page)->toContain("{{ replaying ? replayClock : telemetry.started ? formatLapTime(telemetry.lapTime) : '--:--.---' }}")
        ->and($page)->toMatch('/const replayClock = computed\(\(\) => \{\s*const lapSeconds = result\.value \? result\.value\.lapMs \/ 1000 : telemetry\.value\.lastLap;\s*return formatLapTime\(lapSeconds && replayProgress\.value !== null \? lapSeconds \* replayProgress\.value : null\);\s*\}\);/')
        // A driver's instruments go: the bests, the rev strip with its shift
        // lights, the desktop quick-settings strip and the toolbar's driving
        // controls (restart, pause or quit, fullscreen, the phone's cockpit).
        ->and($page)->toContain('<div v-if="!replaying" class="hud-secondary mt-2 space-y-0.5 text-xs">')
        ->and($page)->toContain('<div v-if="!replaying" class="rev-strip mb-3 flex gap-[3px]"')
        ->and($page)->toMatch('/v-if="!isMobile && !replaying"\s*class="[^"]*"\s*role="group"\s*aria-label="Бързи настройки"/')
        ->and($page)->toMatch('/<button\s+v-if="!replaying"\s+type="button"[^>]*:aria-label="armedAction === \'restart\'/')
        ->and($page)->toContain('v-if="isMobile && !replaying"')
        ->and($page)->toContain('v-else-if="!replaying"')
        ->and($page)->toContain('v-if="cockpitAllowed && !replaying"')
        // The sound and „Без мигащи ефекти“ stay in their places, on desktop
        // too: the toggle's hint names the TV replay.
        ->and($page)->toContain('<template v-if="isMobile || replaying">')
        ->and($page)->toContain('<div v-show="!capture" class="game-toolbar')
        // The speed panel stays, with the pause (speed 0) first; every replay
        // control is a 44 px target.
        ->and($page)->toContain('const REPLAY_SPEEDS = [0, 0.5, 1, 2];')
        ->and($page)->toContain(":aria-label=\"speed ? null : 'Пауза на повторението'\"")
        ->and($page)->toContain('class="relative h-1 min-h-11 w-full cursor-pointer accent-[#e10600]"')
        ->and($page)->toContain('class="min-h-11 rounded px-2 py-1 font-display text-xs font-bold tabular-nums transition"')
        ->and($page)->toContain('class="min-h-11 rounded px-2 py-1 text-[11px] font-semibold uppercase tracking-wider transition"')
        ->and($page)->toContain('class="inline-flex min-h-11 items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold uppercase tracking-wider transition hover:text-white disabled:opacity-50"')
        ->and($page)->toContain('class="min-h-11 rounded-full border border-zinc-600 bg-black/60 px-4 py-1.5 text-sm font-semibold text-zinc-100 transition hover:bg-black/80"')
        // W4.9: the photo in the replay bar on every device; a desktop saves
        // it, a phone shares it.
        ->and($page)->toMatch('/<button\s+v-if="gameApi\.photo"\s+type="button"\s+class="min-h-11[^"]*"\s+aria-label="Снимка на кадъра"\s+title="Снимка"\s+:disabled="capturing"\s+@click="takePhoto"\s*>/')
        ->and($page)->toMatch("/if \(isMobile\.value\) \{\s*await shareBlob\(blob, 'padok-igra\.jpg', blob\.type \|\| 'image\/jpeg'\);\s*\} else \{\s*downloadBlob\(blob, 'padok-igra\.jpg'\);\s*\}/");
});

it('стъпка 7 W4.18, W4.11, W4.13 и W4.8: белезите на зареждането, първата минута, новите посещения, контекстът на споделянето и надписите', function () {
    $page = gamePageFile('Pages/Game/Index.vue');

    preg_match('/const beginTrackingAttempt = \(\) => \{(.*?)\n\};/s', $page, $attempt);

    // The four marks, once each, under TELEMETRY's names; their moments are
    // proven on a stubbed game by page-load-marks-selftest.mjs.
    expect(substr_count($page, "markLoad('click');"))->toBe(1)
        ->and(substr_count($page, "markLoad('warmup');"))->toBe(1)
        ->and(substr_count($page, "markLoad('ready');"))->toBe(1)
        ->and(substr_count($page, "markLoad('started');"))->toBe(1)
        ->and($page)->toContain('performance.mark(`padok:${name}`);')
        ->and($page)->toContain("if (name === 'click') performance.clearResourceTimings();")
        ->and($attempt[1] ?? '')->toMatch("/^\s*markLoad\('started'\);/")
        // The load's numbers ride on the first attempt after a load; the first
        // minute goes once per page load, at 60 s or at the run's end.
        ->and($attempt[1] ?? '')->toContain('const load = loadNumbersDue ? loadNumbers() : null;')
        ->and($attempt[1] ?? '')->toContain("recordVisit('start', load);")
        ->and($attempt[1] ?? '')->toContain('}, load ?? {});')
        ->and($attempt[1] ?? '')->toContain('firstMinute ??= { steps: 0, timer: window.setTimeout(sendFirstMinute, 60_000) };')
        ->and($page)->toMatch('/const sendFirstMinute = \(keepalive = false\) => \{\s*if \(!firstMinute\) return;/')
        ->and($page)->toContain('if (authUser.value) sessionTracker.heartbeat(data);')
        ->and($page)->toContain("else recordVisit('start', data, keepalive);")
        ->and($page)->toContain('if (firstMinute) firstMinute.steps += 1;')
        // The new kinds: abandon at pagehide while loading, replay, photo,
        // Story and the clip with its outcome (a cancel is none).
        ->and($page)->toContain("if (loadStage !== null) recordVisit('abandon', null, true);")
        ->and($page)->toContain("recordVisitOnce('replay');")
        ->and($page)->toContain("recordVisitOnce('photo');")
        ->and($page)->toContain("recordVisitOnce('clip', { outcome: 'failed' });")
        // E-4: a player who leaves while the first clip's encoder warms up is
        // no failed clip, and no „Браузърът не записва клип.“ either.
        ->and($page)->toMatch("/if \(clipBlob\.value === null && game\.value && replaying\.value\) \{\s*recordVisitOnce\('clip', \{ outcome: 'failed' \}\);/")
        ->and($page)->toMatch("/if \(outcome !== 'cancelled'\) \{\s*recordVisitOnce\('clip', \{ outcome \}\);/")
        // The sound at a run's end, as short words the server takes.
        ->and($page)->toMatch('/endData: \(\) => \{.*?typeof value === \'string\' && \/\^\[a-z0-9_-\]\{1,16\}\$\/\.test\(value\).*?return \{ audio_state: word\(status\?\.state\), audio_model: word\(status\?\.model\), muted: typeof muted === \'boolean\' \? muted : null \};/s')
        // W4.11: SHARE-CARD's context; the board's size comes with the saved lap's rank (W5, C4).
        ->and($page)->toContain('resultThinBoard, resultThinFirst, shareContext,')
        ->and($page)->toContain('boardSize: resultMeta.value?.total ?? null,')
        ->and($page)->toContain('hero: (size) => game.value?.captureParcFerme?.(size) ?? Promise.resolve(null),')
        // W4.8: the burn-in rides on the player's clip and photo; the admin's
        // „Надписи“ switch takes it off.
        ->and($page)->toContain('await game.value.recordClip(12, { burnIn: clipBurnIn() })')
        ->and($page)->toContain('await game.value.capturePhoto({ burnIn: clipBurnIn() })')
        ->and($page)->toContain('const burnIn = captureBurnIn.value ? { ...clipBurnIn(), fullSize: true } : null;')
        // W4.13: the capture's camera picker; the portrait chase's preset goes
        // with the capture.
        ->and($page)->toContain(':cameras="captureCameras"')
        ->and($page)->toContain(':camera="captureCamera"')
        ->and($page)->toContain('@camera="setCaptureCamera"')
        ->and($page)->toContain('@burn-in="captureBurnIn = $event"')
        ->and($page)->toMatch('/const exitCapture = \(\) => \{.*?game\.value\?\.setCaptureFraming\?\.\(null\);/s');
});

it('стъпка 7 W5.9: картата на пистата е самият бутон, с българското име и официалното под него', function () {
    $card = (string) file_get_contents(resource_path('js/Components/Game/GameTrackCard.vue'));
    $hero = (string) file_get_contents(resource_path('js/Components/Game/GameLobbyHero.vue'));

    // The root is the card's button: the page's prefetch listeners
    // (@pointerenter, @focus on <GameTrackCard>) fall through to it, and the
    // page queries [data-track-slug].
    expect($card)->toMatch('/<template>\s*<button\s+type="button"\s+:disabled="loading"/')
        ->and($card)->toContain(':data-track-slug="track.slug"')
        ->and($card)->toContain("defineEmits(['start']);")
        ->and($card)->toContain('@click="$emit(\'start\', track.slug)"')
        ->and($card)->not->toContain('inheritAttrs')
        ->and($card)->toContain(':aria-label="`Карай на ${title}${place ? `, ${place}` : \'\'}`"')
        // The Bulgarian title, the official name small, one when they are equal.
        ->and($card)->toContain('const title = computed(() => props.nameBg || props.track.name);')
        ->and($card)->toContain('const officialName = computed(() => (props.track.name && props.track.name !== title.value ? props.track.name : null));')
        ->and($card)->toContain('<span v-if="officialName" class="track-card-official ')
        ->and($card)->toContain('<GameSeasonChip :season="season" />')
        // Off-season rotation weeks have no race weekend.
        ->and($card)->toContain("{{ weekTrackKind === 'rotation' ? 'Зимна купа' : 'Уикендът' }}")
        // The hero's circuit reads the same way, with its season chip.
        ->and($hero)->toContain('{{ trackName || track.name }}</h2>')
        ->and($hero)->toContain('<p v-if="trackName && trackName !== track.name" ')
        ->and($hero)->toContain('<GameSeasonChip :season="season" class="mt-2" />');

    // Phone first: below Tailwind's sm each card is one row of a fixed height
    // (the card's scoped CSS), so the 24 tracks do not take 350 px each.
    preg_match('/@media not all and \(min-width: 640px\) \{(.*?)\n\}/s', $card, $phone);
    preg_match('/\.track-card-main \{[^}]*?[\s;]height: ([\d.]+)rem;/', $phone[1] ?? '', $height);
    expect($height[1] ?? null)->not->toBeNull()
        ->and((float) ($height[1] ?? 0))->toBeLessThanOrEqual(10.0);
});

it('стъпка 7 W5.9: кръгът и датата на картата са по София, с месеци от таблица', function () {
    $targets = (string) file_get_contents(resource_path('js/game/lapTargets.js'));
    $chip = (string) file_get_contents(resource_path('js/Components/Game/GameSeasonChip.vue'));

    // The server renders the lobby first and the browser must print the same
    // bytes: a fixed zone, the month from a table, nothing relative to now.
    expect($targets)->toContain("timeZone: 'Europe/Sofia',")
        ->and($targets)->toContain("const MONTHS_SHORT = Object.freeze(['яну', 'фев', 'мар', 'апр', 'май', 'юни', 'юли', 'авг', 'сеп', 'окт', 'ное', 'дек']);")
        ->and($targets)->toContain('return day === null ? `Кръг ${round}` : `Кръг ${round} · ${day.day} ${MONTHS_SHORT[day.month - 1]}`;')
        ->and($targets)->not->toContain('Date.now()')
        ->and($targets)->not->toContain('new Date()')
        ->and($targets)->not->toContain('toLocaleDateString(')
        ->and($chip)->toContain("import { seasonChipText } from '@/game/lapTargets.js';")
        ->and($chip)->toContain('const text = computed(() => seasonChipText(props.season));');
});

it('стъпка 7 W5.10: ред 0 е Чичо Падок, празната класация кани да караш, иконата казва управлението', function () {
    $targets = (string) file_get_contents(resource_path('js/game/lapTargets.js'));
    $row = (string) file_get_contents(resource_path('js/Components/Game/GameBoardTargetRow.vue'));
    $empty = (string) file_get_contents(resource_path('js/Components/Game/GameBoardEmpty.vue'));
    $steer = (string) file_get_contents(resource_path('js/Components/Game/GameSteerIcon.vue'));
    $card = (string) file_get_contents(resource_path('js/Components/Game/GameTrackCard.vue'));

    // W5-D13: row 0 is the official target, tagged „Цел“ where a real row
    // has its rank, so the real rows keep their numbers from 1.
    expect($row)->toContain('const row = computed(() => officialBoardRow(props.lapMs));')
        ->and($row)->toMatch('/<template>\s*<li v-if="row"/')
        ->and($targets)->toContain('return { name: OFFICIAL_GHOST_NAME, tag: TARGET_LABELS.official, time: formatLapTime(lapMs / 1000) };')
        // An empty board is a call to drive, not a dead line.
        ->and($empty)->toMatch('/<template>\s*<button\s+type="button"/')
        ->and($empty)->toContain("defineEmits(['start']);")
        ->and($empty)->toContain('@click="$emit(\'start\', slug)"')
        ->and($empty)->toContain('Карай и вземи №1')
        // The card says when №1 is still free.
        ->and($card)->toContain('<span v-if="free" ')
        ->and($card)->toContain('>№1 е свободно</span>')
        // The steering icon carries its own label.
        ->and($steer)->toContain('role="img"')
        ->and($steer)->toContain(':aria-label="`Управление: ${label}`"');

    // The labels are GameLapRecord's, word for word.
    preg_match('/export const STEER_LABELS = Object\.freeze\(\{(.*?)\}\);/s', $targets, $labels);
    preg_match_all("/^\s+(\w+): '([^']*)',$/m", $labels[1] ?? '', $pairs);
    expect(array_combine($pairs[1], $pairs[2]))->toBe(GameLapRecord::STEER_CLASS_LABELS);
});

it('стъпка 7 W5.11: прогнозата и реалният рекорд във входа — за играч и за гост, и нищо без връзка', function () {
    $line = (string) file_get_contents(resource_path('js/Components/Game/GamePredictionLine.vue'));
    $hero = (string) file_get_contents(resource_path('js/Components/Game/GameLobbyHero.vue'));
    $card = (string) file_get_contents(resource_path('js/Components/Game/GameTrackCard.vue'));
    $targets = (string) file_get_contents(resource_path('js/game/lapTargets.js'));

    expect($line)->toContain("return 'Лигата на прогнозите · Регистрирай се и прогнозирай';")
        ->and($line)->toContain('return `Не си прогнозирал: ${props.cta.raceNameBg}${lock ? ` · Заключва се ${lock}` : \'\'}`;')
        // A line that leads nowhere is worse than none.
        ->and($line)->toContain('if (!props.cta?.url) {')
        ->and($line)->toMatch('/<a\s+v-if="text"\s+:href="cta\.url"/')
        ->and($hero)->toContain('prediction: { type: Object, default: null },')
        ->and($hero)->toContain('<GamePredictionLine :cta="prediction" class="hero-copy mt-2" />')
        // The home page's lock time, 'd.m, H:i' in Sofia.
        ->and($targets)->toContain('return `${twoDigits(time.day)}.${twoDigits(time.month)}, ${twoDigits(time.hour)}:${twoDigits(time.minute)}`;')
        // The real lap record on the track's card, when the circuit has one.
        ->and($card)->toContain('<div v-if="lapRecord" class="track-card-record ')
        ->and($card)->toContain('Реалният рекорд <span class="font-display font-bold tabular-nums text-zinc-200">{{ lapRecord.time }}</span> · {{ lapRecord.driver }} ({{ lapRecord.year }})');
});

it('стъпка 7 H2: чипът „Тук кара и Никола Цолов“ на картата', function () {
    $card = (string) file_get_contents(resource_path('js/Components/Game/GameTrackCard.vue'));

    expect($card)->toMatch('/<span v-if="tsolov" class="[^"]*">Тук кара и Никола Цолов · Формула 2<\/span>/');
});

it('стъпка 7 W5.12: тостът на обиколката и реакцията се четат от екранния четец и не спират карането', function () {
    $toast = (string) file_get_contents(resource_path('js/Components/Game/GameHotlapToast.vue'));
    $readout = (string) file_get_contents(resource_path('js/Components/Game/GameReactionReadout.vue'));
    $targets = (string) file_get_contents(resource_path('js/game/lapTargets.js'));

    // The region is the persistent root and only the text comes and goes
    // (GameCoachHint's pattern); the toast has nothing to press.
    expect($toast)->toMatch('/<template>\s*<div role="status" aria-live="polite" class="pointer-events-none">\s*<p\s+v-if="text"/')
        ->and(substr_count($toast, 'role="status"'))->toBe(1)
        ->and($toast)->not->toContain('<button')
        ->and($toast)->not->toMatch('/<a\s/')
        ->and($toast)->not->toContain('@click')
        ->and($readout)->toMatch('/<template>\s*<div role="status" aria-live="polite" class="pointer-events-none">\s*<p\s+v-if="text"/')
        ->and($targets)->toContain('return `Реакция ${bgSeconds(reactionMs, 2)}`;');
});

it('стъпка 7 W5.5: предложението за лекия режим пита, без да взима фокуса', function () {
    $offer = (string) file_get_contents(resource_path('js/Components/Game/GameLiteOffer.vue'));
    preg_match('~<template>(.*)</template>~s', $offer, $template);

    expect($offer)->toContain("defineEmits(['accept', 'dismiss']);")
        ->and($template[1] ?? '')->toMatch('/^\s*<div role="alert"/')
        ->and($template[1] ?? '')->toMatch('/<button\s+type="button"[^>]*@click="\$emit\(\'accept\'\)"\s*>\s*Пробвай лекия режим\s*<\/button>/')
        ->and($template[1] ?? '')->toMatch('/<button\s+type="button"[^>]*@click="\$emit\(\'dismiss\'\)"\s*>\s*Не сега\s*<\/button>/')
        // The player is driving: nothing takes the focus.
        ->and($template[1] ?? '')->not->toContain('autofocus')
        ->and($offer)->not->toMatch('/\.focus\(/');
});

it('стъпка 7 W5.11: резултатът кани към прогноза, без да пипа бутоните на телефона', function () {
    $result = gamePageFile('Components/Game/GameResultDialog.vue');

    // The line is the page's own component, handed over (provide): a static
    // import here would fold the page out of the Vite manifest.
    expect($result)->toContain('GamePredictionLine, isMobile, predictionCta,')
        ->and($result)->not->toContain('import GamePredictionLine from')
        ->and(substr_count($result, '<GamePredictionLine '))->toBe(2)
        // On a desktop it stands in the footer's last row, beside a player's
        // „Мнение за играта“ or alone for a guest…
        ->and($result)->toMatch('/<div v-if="!isMobile && \(authUser \|\| predictionCta\)" class="flex basis-full [^"]*">\s*<GamePredictionLine v-if="predictionCta" :cta="predictionCta" class="w-px grow [^"]*" \/>\s*<button v-if="authUser" type="button" class="min-h-11 [^"]*" @click="openGameFeedback">Мнение за играта<\/button>\s*<\/div>/')
        // …on a phone both end the body, right above the source line: held
        // sideways, the footer is one row (W6.10) and lies under the thumbs.
        ->and($result)->toMatch('/<button v-if="authUser && isMobile" type="button" class="[^"]*min-h-11[^"]*" @click="openGameFeedback">Мнение за играта<\/button>\s*<GamePredictionLine v-if="predictionCta && isMobile" :cta="predictionCta" [^>]*\/>\s*<!--.*?-->\s*<p [^>]*>\s*Трасе © OpenStreetMap/s');

    // The body is the dialog's one scroll; the pinned actions have none.
    preg_match('/class="(flex shrink-0 flex-wrap [^"]*)"/', $result, $footer);
    expect($footer[1] ?? 'overflow')->not->toContain('overflow')
        ->and(substr_count($result, 'overflow-y-auto'))->toBe(1);
});

it('стъпка 7 W5.12: „Обиколка след обиколка“ се пуска от резултата, където страницата я предлага', function () {
    $result = gamePageFile('Components/Game/GameResultDialog.vue');

    // The page says who has it (a player with a saved lap here: a guest's laps
    // and a first lap keep the full result) and keeps the answer (setHotlap).
    expect($result)->toContain('hotlapAvailable, setHotlap, settings,')
        ->and(substr_count($result, 'hotlapAvailable"'))->toBe(1)
        ->and($result)->toMatch('/<label v-if="hotlapAvailable"[^>]*>\s*<input\s+type="checkbox"\s+class="[^"]*"\s+:checked="settings\.hotlap"\s+@change="setHotlap\(\$event\.target\.checked\)"\s*\/>\s*<span><span class="[^"]*">Обиколка след обиколка<\/span>Без екрана с резултата: времето излиза горе и следващата обиколка тръгва веднага\.<\/span>\s*<\/label>/')
        ->and($result)->not->toContain('settings.hotlap =');
});

it('стъпка 7 W5.6: телеметрията рисува само частите на HUD-а, които я четат', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    $stage = gamePageFile('Components/Game/GameStage.vue');

    // Thirty new telemetry objects a second used to render PublicLayout and the
    // whole page. The stage is a slot with a render scope of its own, and so is
    // each part of the HUD that reads the telemetry (stage-scope-selftest counts
    // the renders and finds a read outside the cells).
    expect($page)->toContain('const telemetry = shallowRef(emptyTelemetry());')
        ->and($page)->toContain("import GameStage from '@/Components/Game/GameStage.vue';")
        ->and($page)->toContain("import HudCell from '@/Components/Game/GameStage.vue';")
        ->and($page)->toMatch('/<GameStage v-else>\s*<div\s+ref="gameStage"/')
        ->and(substr_count($page, '<HudCell>'))->toBe(2)
        // A compiled slot: Vue compares its dynamic nodes only.
        ->and($stage)->toMatch('/<template>\s*<slot \/>\s*<\/template>/')
        // The page's live regions are the ones from before the split.
        ->and(substr_count($page, 'aria-live="polite"'))->toBe(4)
        ->and(substr_count($page, 'role="status"'))->toBe(12);
});

it('стъпка 7 W5.4: след изгубен контекст карането тръгва само, без екрана преди старта', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    preg_match('/const startGame = async \(.*?\n\};/s', $page, $start);
    preg_match('/const beginLap = \(\) => \{(.*?)\n\};/s', $page, $beginLap);
    preg_match('/const teardown = \(keepPresentation\) => \{(.*?)\n\};/s', $page, $teardown);

    // recoveryPolicy.js decides what resumes; Game only takes the two options, and
    // the page starts the run through beginLap (page-rebuild-selftest runs all of it).
    expect($page)->toContain("const armed = rebuildResume({ action: 'rebuild' }, { ...run, cameraMode: settings.value.camera, transmission: transmission.value });")
        ->and($start[0] ?? '')->toContain('preStart.value = resume === null;')
        ->and($start[0] ?? '')->toMatch('/resume: resume\?\.resume,\s*autoArm: resume !== null,/')
        ->and($start[0] ?? '')->toMatch('/if \(resume\) \{\s*(?:\/\/[^\n]*\s*)*beginLap\(\);\s*stageRecovering\.value = false;\s*showStageNote\(RECOVERY_COPY\.rebuilt\);.*?\} else if \(!instance\.lowPower\) \{\s*instance\.startAttract\(\);/s')
        // The time rides on a second failure report, never on the run's error
        // event: its server rules take no such key and would drop the batch.
        ->and($start[0] ?? '')->toContain('reportFailure({ ...resume, context: failureContextNow(instance, rebuildDuration({ ...resume, armedAt: performance.now() })) });')
        // Fullscreen, the landscape and the tilt need a tap: only the pre-start's
        // „Карай“ asks for them, and a rebuild that starts by itself keeps them.
        ->and($beginLap[1] ?? '')->toMatch('/if \(preStart\.value\) \{\s*windowedByChoice = false;.*?enterImmersive\(\);/s')
        ->and($beginLap[1] ?? '')->toMatch('/if \(preStart\.value\) \{\s*if \(controlMode\.value === \'tilt\'\) \{\s*enableTilt\(\);\s*\}\s*requestMobileLandscape\(\);/')
        ->and($teardown[1] ?? '')->toMatch('/if \(keepPresentation\) \{\s*releaseAllTouchControls\(\);\s*\} else \{.*?immersive\.value = false;\s*leaveMobilePresentation\(\);\s*disableTilt\(\);\s*\}/s')
        ->and($page)->toContain('const stillActive = () => mobileDriving.value && presentationRun === mobilePresentationRun;')
        // The player is away, or his full screen went meanwhile: the run waits on
        // the pause sheet, which says that it starts over; „Продължи“ is the tap
        // that brings the full screen back.
        ->and($start[0] ?? '')->toMatch("/if \(resume\.held \|\| document\.hidden \|\| !document\.hasFocus\(\) \|\| \(resume\.fullscreen && !immersive\.value && !document\.fullscreenElement\)\) \{\s*holdPause\('rebuilt'\);/")
        ->and(gamePageFile('Components/Game/GamePauseSheet.vue'))->toContain("{{ pauseReason === 'rebuilt' ? 'Графиката се рестартира — пускаме те от старта.'")
        ->and($page)->toMatch('/const resumeDriving = \(backToImmersive\) => \{.*?\} else \{\s*(?:\/\/[^\n]*\s*)*restoreImmersiveForNextRun\(\);\s*\}/s')
        // W2-REC-1 and W2-REC-2: R on the podium and a duel from the board
        // over a lost game go through the rebuild that waits there.
        ->and($page)->toMatch('/const restart = \(\) => \{\s*const instance = game\.value;(?:\s*\/\/[^\n]*)*\s*if \(!instance \|\| loading\.value \|\| runDeferredRebuild\(\)\) \{/')
        ->and($page)->toMatch('/failureTrack\.rivalUserId = row\.user_id;\s*newLap\(\);/')
        // Without the pre-start over it a key reaches the toolbar's buttons: no
        // photo of a Game that is still being built, as no restart.
        ->and($page)->toContain('if (!gameApi.value.photo || capturing.value || loading.value || !game.value) {');
});

it('стъпка 7 W5.2 и W5.7: стаята е готова преди играта, болидът тръгва след чънка, пистата се пита от сървъра', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    preg_match('/const startGame = async \(.*?\n\};/s', $page, $start);
    $start = $start[0] ?? '';

    $probe = strpos($start, 'webglProbeResult = probeWebGL();');
    $car = strpos($start, 'carBuffer = fetch(carUrl).then((file) => file.arrayBuffer()).catch(() => null);');
    $import = strpos($start, 'importGameModule().then(');
    $room = strpos($start, 'await module.roomReady;');
    $game = strpos($start, 'new Game(');

    // The car's bytes start as soon as the Game chunk is in (W5.7): beside it they shared the line with what everything
    // else waits for. Only on the page's first load, a later Game finds the model in memory, and only while that load
    // is still wanted. The URL is the server's (GameLobbyAssets).
    expect($probe)->toBeInt()
        ->and($import)->toBeGreaterThan((int) $probe)
        ->and($car)->toBeGreaterThan((int) $import)
        ->and($start)->toMatch('/importGameModule\(\)\.then\(async \(module\) => \{\s*if \(carUrl && loadRun === gameLoadRun\) \{\s*carBuffer = fetch\(carUrl\)/')
        // W5.2: a desktop's composer and shadows are a chunk of their own, settled before the Game is built.
        ->and($room)->toBeGreaterThan((int) $car)
        ->and($game)->toBeGreaterThan((int) $room)
        ->and($start)->toContain('const carUrl = GameClass === null && props.lobbyAssets?.car;')
        ->and($start)->toContain("detail: instance.roomFallback === 'load' ? 'room' : `room_\${instance.roomFallback}`,")
        // Production sends no cache rule for the track files, and a browser may keep an old one for two weeks: a start
        // asks the server; a rebuild, and a start without a network, take the browser's copy.
        ->and($start)->toContain('const fetchTrack = (cache) => fetch(`/game-tracks/${track.slug}.json`, { cache });')
        ->and($start)->toContain("fetchTrack(rebuild ? 'force-cache' : 'no-cache').catch(() => fetchTrack('force-cache')).then(settled, (cause) => {");
});

it('стъпка 7 W5: бележките над карането са свой чънк, а страницата остава под името си в манифеста', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    $config = (string) file_get_contents(base_path('vite.config.js'));

    // The hotlap's toast, the reaction and the lite offer are fetched after
    // „Карай“ with the result: no visitor's lobby waits for them.
    expect($page)->toContain("const GameDriveNotes = defineAsyncComponent(() => import('@/Components/Game/GameDriveNotes.vue'));")
        ->and($page)->toContain('<GameDriveNotes v-if="lazyPartsWanted" ref="driveNotes" />')
        ->and($page)->not->toMatch('/^import Game(DriveNotes|HotlapToast|ReactionReadout|LiteOffer) from/m');

    // Their words come from lapTargets.js, which the page's chunk holds. A lazy
    // chunk may take from it only what the page's own module exports, or Rollup
    // makes the page an anonymous `_Index` chunk and /game answers 500.
    $shared = array_values(array_filter(
        array_intersect(gamePageStaticModules(['Components/Game/GameDriveNotes.vue']), gamePageStaticModules(['Pages/Game/Index.vue'])),
        fn (string $module): bool => preg_match('~([\'"`])(?:[^\'"`\n]*/)?'.preg_quote(basename($module), '~').'\1~', $config) !== 1,
    ));
    $exported = strpos($page, "export { hotlapToastText, reactionText } from '@/game/lapTargets.js';");
    expect($shared)->toBe(['game/lapTargets.js'])
        ->and($exported)->toBeInt()
        ->and($exported)->toBeLessThan((int) strpos($page, '<script setup>'));

    // With a client build (GAME_BUILD_DIR as for the chunk ceilings).
    $buildDir = rtrim((string) (getenv('GAME_BUILD_DIR') ?: public_path('build')), '/\\');
    if (! is_file($buildDir.'/manifest.json')) {
        return;
    }
    $manifest = json_decode((string) file_get_contents($buildDir.'/manifest.json'), true, flags: JSON_THROW_ON_ERROR);
    expect($manifest)->toHaveKey('resources/js/Pages/Game/Index.vue')
        ->and($manifest['resources/js/Pages/Game/Index.vue']['dynamicImports'] ?? [])->toContain('resources/js/Components/Game/GameDriveNotes.vue')
        ->and($manifest['resources/js/Components/Game/GameDriveNotes.vue']['imports'] ?? [])->toContain('resources/js/Pages/Game/Index.vue');
});

it('стъпка 7 W5.5: лекият режим се предлага веднъж на устройство, а „да“ пуска нова игра', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    $notes = gamePageFile('Components/Game/GameDriveNotes.vue');
    preg_match('/const startLiteMode = \(\) => \{(.*?)\n\};/s', $page, $lite);

    // A live switch to the rescue look would relink every program on a device
    // that already stutters: a yes builds a new Game (PERF-PROGRAMS, option N).
    expect($page)->toContain("const LITE_OFFER_KEY = 'padok-game-lite-offer';")
        ->and($page)->toContain('liteOffer: !safeGraphics.value && localStore()?.getItem(LITE_OFFER_KEY) === null,')
        // A storage that throws on the first read gives no offer, and the game starts.
        ->and($page)->toMatch("/const localStore = \(\) => \{\s*try \{\s*(?:\/\/[^\n]*\s*)*window\.localStorage\.getItem\(''\);\s*return window\.localStorage;/")
        ->and($page)->toContain('instance.onLiteOffer = () => driveNotes.value?.offerLiteMode();')
        ->and($lite[1] ?? '')->toMatch('/sendFirstMinute\(\);\s*useSafeGraphics\(\);\s*rememberSafeGraphics\(\);\s*startAgain\(\{ rebuild: true, resume: /')
        ->and($lite[1] ?? '')->not->toContain('setQuality')
        ->and($notes)->toMatch('/localStorage\.setItem\(LITE_OFFER_KEY, accepted \? \'yes\' : \'no\'\);.*?if \(accepted\) \{\s*startLiteMode\(\);/s')
        // Behind an overlay Shift+Tab would still reach its buttons.
        ->and($notes)->toContain('computed(() => offered.value && activeDialog.value === null && !pauseMenuOpen.value && !replaying.value);')
        ->and($notes)->toContain('v-if="offerShown"');
});

it('стъпка 7 W5.12: „Обиколка след обиколка“ само с влязло време, реакцията само от клавиш', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    $notes = gamePageFile('Components/Game/GameDriveNotes.vue');
    $sheet = gamePageFile('Components/Game/GamePauseSheet.vue');
    preg_match('/const onFinish = \(res\) => \{(.*?)\n\};/s', $page, $onFinish);

    // A guest's laps and a first lap keep the full result, and so does a page
    // whose notes' chunk never came. The next run starts after Game's step,
    // through the result's own „Нова обиколка“.
    expect($page)->toContain('hotlap: false,')
        ->and($page)->toMatch("/case 'hotlap':\s*return typeof value === 'boolean';/")
        ->and($page)->toContain("const hotlapAvailable = computed(() => authUser.value !== null && rivals.value === 'solo' && userBests.value.lap_ms !== null);")
        ->and($onFinish[1] ?? '')->toMatch('/if \(settings\.value\.hotlap && hotlapAvailable\.value && driveNotes\.value\) \{.*?if \(res\.valid && res\.trace\) \{\s*driveNotes\.value\.showLap\(.*?submitLap\(res\);\s*\}.*?nextTick\(newLap\);\s*return;\s*\}\s*result\.value = res;/s')
        // With no dialog open to say it, a refused save is a word on the stage.
        ->and($page)->toMatch('/if \(result\.value === null\) \{\s*showStageNote\(submitError\.value, 5000\);/')
        // No dialog opens any more, so the way out is in the pause sheet too.
        ->and($page)->toMatch("/provide\('padok-game-page', \{.*?hotlapAvailable,\s*setHotlap: /s")
        ->and($sheet)->toMatch('/<label v-if="hotlapAvailable"[^>]*>\s*<input[^>]*:checked="settings\.hotlap"\s*@change="setHotlap\(\$event\.target\.checked\)"/')
        ->and($sheet)->toContain('Обиколка след обиколка')
        // The toast blocks nothing, and it is no part of the aria-hidden HUD.
        ->and($notes)->toMatch('/<template>\s*<div\s+v-if="!capture"\s+class="pointer-events-none /')
        ->and(strpos($page, '<GameDriveNotes'))->toBeGreaterThan((int) strpos($page, 'class="hud-minimap'))
        // The reaction: a throttle key's own time stamp, never a held key's repeat, on a desktop.
        ->and($notes)->toContain('const reactionMs = event.timeStamp - lightsOutAt;')
        ->and($notes)->toContain('if (!event.repeat && reactionMs < REACTION_LIMIT_MS) {')
        ->and($notes)->toContain('<GameReactionReadout v-if="!isMobile" :reaction-ms="readout.reactionMs" />');
});

it('стъпка 7 W5.9–W5.11 и H2: лобито е сезонът, празната класация кани, прогнозата стига до резултата', function () {
    $page = gamePageFile('Pages/Game/Index.vue');

    expect($page)->toContain('seasonOrder: props.seasonTracks.map((entry) => entry.slug),')
        ->and($page)->toMatch('/<GameTrackCard\s+:track="track"\s+:name-bg="trackNameBg\(track\)"/')
        ->and($page)->toContain(':season="seasonOf(track.slug)"')
        ->and($page)->toContain(':lap-record="lapRecords[track.slug]"')
        ->and($page)->toContain(':free="isFreeTrack(track)"')
        ->and($page)->toContain(':tsolov="tsolovHere && track.slug === weekTrack"')
        ->and($page)->toContain(':season="seasonOf(featuredTrack?.slug)"')
        ->and($page)->toContain(':prediction="nextPredictionCta"')
        // Row 0 on the lap tabs only; the button starts a run on the shown board,
        // without remembering a mode (only the pre-start's switch does).
        ->and($page)->toContain("const boardTargetMs = computed(() => (boardTab.value === 'race' ? null : boardOfficialMs.value));")
        ->and($page)->toMatch('/<ol v-if="boardTargetMs \|\| displayedBoardRows\.length > 0"[^>]*>\s*<GameBoardTargetRow :lap-ms="boardTargetMs" \/>/')
        // Another track's target never stands on a board that still loads.
        ->and($page)->toMatch('/const toggleBoard = async \(slug\) => \{.*?boardOfficialMs\.value = null;.*?boardLoading\.value = true;/s')
        // Not while a game loads: a key would change the mode of that one.
        ->and($page)->toContain('<GameBoardEmpty v-if="displayedBoardRows.length === 0" :slug="track.slug" :disabled="loading"')
        ->and($page)->toMatch('/const startFromBoard = \(track\) => \{(?:(?!settings\.value\.mode).)*?rivals\.value = race \? \'race\' : \'solo\';(?:(?!settings\.value\.mode).)*?startGame\(track\);\s*\};/s')
        ->and($page)->toMatch('/const startFromBoard = \(track\) => \{.*?settings\.value\.raceLevel = boardRace\.value\.level;\s*settings\.value\.raceLaps = boardRace\.value\.laps;\s*\}\s*startGame\(track\);/s')
        ->and($page)->not->toContain('бъди първи')
        ->and($page)->toContain('<GameSteerIcon :steer-class="row.steer_class"')
        // The result dialog takes the line and its data from the page: a static
        // import there would fold the page out of the Vite manifest.
        ->and($page)->toContain('GameIcon, GamePredictionLine,')
        ->and($page)->toContain('predictionCta: computed(() => props.nextPredictionCta),');
});

it('стъпка 7 W6.9: имената и числата на страницата са на български', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    $card = gamePageFile('Components/Game/GameTrackCard.vue');
    $hero = gamePageFile('Components/Game/GameLobbyHero.vue');

    // The HUD's header says the track's Bulgarian name; the lobby adds the place where the name does not say it
    // (bgFormat.js). The catalogue's Latin `location` is on no screen.
    expect($page)->toMatch('/<div v-if="!isMobile" class="hud-secondary [^"]*">\s*<span class="[^"]*">\{\{ trackNameBg\(selectedTrack\) \}\}<\/span>/')
        ->and($card)->toContain('const place = computed(() => bgPlace(props.track.slug));')
        ->and($hero)->toContain('const place = computed(() => (props.track ? bgPlace(props.track.slug) : null));')
        ->and($page.$card.$hero)->not->toMatch('/\b(?:selectedTrack|track)\.location\b/')
        // The labels. bg-format-selftest scans every text of the game for a Latin „s“, „#“, „Δ“ and a decimal dot.
        ->and($page)->toContain('срещу {{ ghostTag }}')
        ->and($page)->toContain('Обиколка {{ Math.min(Math.max(telemetry.raceLap, 1), telemetry.raceTotalLaps) }}/{{ telemetry.raceTotalLaps }}')
        // The longer word does not widen the timing panel over it.
        ->and($page)->toContain("<div class=\"flex items-stretch gap-1.5\" :class=\"isMobile ? '' : 'w-0 min-w-full [&>*]:shrink-0'\">")
        ->and($page)->toContain('title="Компактно табло"')
        ->and($page)->toMatch('/title="Размазване при скорост"\s*@click="toggleMotionBlur"\s*>\s*Размазване\s*<\/button>/')
        ->and($page)->toContain("{{ settings.camera === 'onboard' ? 'Кокпит' : 'Отзад' }}")
        ->and($page)->toMatch('/Личен рекорд <span class="[^"]*">\{\{ formatMs\(userBests\.lap_ms\) \}\}<\/span>/')
        ->and($page)->toContain("{{ String(speed).replace('.', ',') }}×")
        // One name for the chase camera: the toolbar, the cards, the replay and the pause sheet.
        ->and($page)->not->toMatch('/\'(?:Отвън|Чейс)\'|външна камера/u')
        ->and($card)->toContain('м денивелация')
        // The full settings tell only a phone held upright to turn, as the first run's card does.
        ->and(gamePageFile('Components/Game/GamePrestartSettings.vue'))->toMatch('/<div class="landscape:hidden">↻ След „Карай“ завърти телефона/');
});

it('стъпка 7 W6.10: резултатът се споделя само от лентата, а анализът мери срещу духа от „Времена“', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    $result = gamePageFile('Components/Game/GameResultDialog.vue');
    $bar = gamePageFile('Components/Game/GameShareBar.vue');

    // W6-D19: one share entry, the bar in the body. A player's valid lap begins it with „Предизвикай приятел“ (its
    // link is a duel with his own ghost); the footer has no share button and nobody calls the bar from outside.
    expect(substr_count($result, '<GameShareBar'))->toBe(1)
        ->and($result)->toContain(':lead="resultShareLead"')
        ->and($page)->toContain('const resultShareLead = computed(() => result.value?.valid === true && authUser.value !== null);')
        ->and($bar)->toContain("{{ lead ? 'Предизвикай приятел' : 'Сподели' }}")
        ->and($result)->not->toContain('Предизвикай приятел')
        ->and($result)->not->toContain('name="share"')
        ->and($page.$result)->not->toContain('resultShareBar')
        // The Times tab and the analysis take the same ghost, so both say the same difference.
        ->and($result)->toMatch('/<LapAnalysis\s+v-if="analysis && resultTab === \'analysis\'"[^>]*\s:target="resultTarget"\s+:lap-ms="result\.lapMs"\s*\/>/')
        ->and($page)->toMatch('/const resultTargetLine = computed\(\(\) => \{\s*const reference = resultTarget\.value;.*?\(personal && reference\.lapMs === resultReference\.value\.pb\)/s');
});

it('стъпка 7 W6.11: табовете на резултата имат панел и стрелки, а бутонът на класацията казва коя писта', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    $result = gamePageFile('Components/Game/GameResultDialog.vue');

    // result-dialog-selftest mounts the tabs and presses the keys.
    expect($result)->toMatch('/role="tab"\s+aria-controls="result-panel"\s+:tabindex="resultTab === tab\.v \? 0 : -1"/')
        ->and($result)->toContain('@keydown.left.right.prevent="openOtherTab"')
        ->and($result)->toMatch('/<div\s+id="result-panel"\s+:role="analysis \? \'tabpanel\' : null"/')
        // The tab that is not open has tabindex -1: the dialog's own Tab ring leaves it out too.
        ->and($page)->toContain('.filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0')
        // 24 boards, 24 names; the cup is decoration.
        ->and($page)->toMatch('/:aria-label="`Класация: \$\{trackNameBg\(track\)\}`"\s*@click="toggleBoard\(track\.slug\)"\s*>\s*<span><span aria-hidden="true">🏆<\/span> Класация<\/span>/u')
        ->and(substr_count($page, '🏆'))->toBe(1)
        ->and(gamePageFile('Components/Game/GamePodiumDialog.vue'))->toContain('Победа! <span aria-hidden="true">🏆</span>');
});

it('стъпка 7 W7.7: сигналите са извън пътя — една колона на десктопа, хапче и един ред на телефона', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    $notes = gamePageFile('Components/Game/GameDriveNotes.vue');
    preg_match('/<div\s+v-show="!capture"\s+class="hud-signals pointer-events-none".*?\n {16}<\/div>\n/s', $page, $block);
    $signals = (string) preg_replace('/<!--.*?-->/s', '', $block[0] ?? '');
    $places = array_map(fn (string $part): int => (int) strpos($signals, $part), [
        '>СПИРАЙ<', 'v-if="beyondLimitsShown"', 'v-if="splitChipShown"', 'v-if="raceMessages.length"', '<GameDriveNotes ',
    ]);
    $inOrder = $places;
    sort($inOrder);

    // One block has them all, „СПИРАЙ“ first: the rest comes and goes under it
    // (hud-signals-selftest mounts it, on a phone and on a desktop).
    expect(min($places))->toBeGreaterThan(0)
        ->and($places)->toBe($inOrder)
        ->and(substr_count((string) preg_replace('/<!--.*?-->/s', '', $page), '>СПИРАЙ<'))->toBe(1)
        // A desktop's column begins where the start lights hang (120 px), and under
        // them (48 px and a gap) while they are lit.
        ->and($signals)->toContain("isMobile ? 'contents' : ['absolute inset-x-0 z-20 flex flex-col items-center gap-2 px-4', launchLights === null ? 'top-[7.5rem]' : 'top-44'],")
        ->and($page)->toContain(":class=\"isMobile ? 'top-24' : 'top-[7.5rem]'\"")
        // A phone's pill has the driver's speed and „СПИРАЙ“, and none under the lights.
        ->and($signals)->toMatch('/v-if="brakeCueShown \|\| \(isMobile && cockpitView && launchLights === null\)"\s*class="hud-pill"/')
        ->and($signals)->toContain('{{ telemetry.speedForward ?? telemetry.speed }}</span>')
        // W5's parts stand in the same places, the offer beside the road.
        ->and($notes)->toContain(":class=\"isMobile ? 'contents' : 'flex w-full flex-col items-center gap-2'\"")
        ->and($notes)->toMatch('/<div class="hud-line contents">\s*<GameHotlapToast [^>]*\/>\s*<GameReactionReadout [^>]*\/>\s*<\/div>\s*<GameLiteOffer\s+v-if="offerShown"\s+class="hud-offer pointer-events-auto"\s+:compact="isMobile"/')
        // Nobody keeps the places of before: 34 % of a phone's height is the far road.
        ->and($page.$notes)->not->toContain('top-[34%]')
        ->and($page.$notes)->not->toContain('top-[max(22%,15rem)]')
        ->and($page.$notes)->not->toContain('top-[9.25rem]');

    // The phone's places, in the unscoped styles (GameDriveNotes.vue shares them),
    // against camera.js's view of a flat road: all above the driver's horizon,
    // also at 360 px and in an iPhone's Safari, whose bar leaves 331–340 px.
    $rem = function (string $rule, string $value) use ($page): float {
        preg_match('/^\.game-stage-mobile '.preg_quote($rule, '/').' \{\n(?:[^}]*\n)? {4}'.$value.'/m', $page, $found);

        return 16 * (float) ($found[1] ?? 1000);
    };
    preg_match('/^ {4}onboardFovPilot: (\d+),$/m', (string) file_get_contents(resource_path('js/game/camera.js')), $fov);
    preg_match('/"pitchDeg":([\d.]+)/', (string) file_get_contents(resource_path('js/game/carBoot.generated.js')), $pitch);
    preg_match('/const minimapCss = computed\(\(\) => \(isMobile\.value \? (\d+) : \d+\)\);/', $page, $map);
    $pill = $rem('.hud-pill', 'top: ([\d.]+)rem;') + 26; // 24 px of digits and py-px
    $line = $rem('.hud-line', 'top: ([\d.]+)rem;') + $rem('.hud-line', 'max-height: ([\d.]+)rem;');
    foreach ([[640, 360], [667, 375], [800, 360], [844, 390], [915, 412], [667, 331], [750, 340]] as [$width, $height]) {
        $horizon = $height / 2 * (1 - tan(deg2rad((float) ($pitch[1] ?? 0))) * $width / $height / tan(deg2rad((float) ($fov[1] ?? 1) / 2)));
        expect($line)->toBeLessThan($horizon, "{$width}x{$height}: the line ends at {$line} px, the horizon is at {$horizon}")
            ->and($pill)->toBeLessThan($rem('.hud-line', 'top: ([\d.]+)rem;'));
    }
    // Beside the minimap, not on it.
    preg_match('/^\.game-stage-mobile \.hud-pill,\n\.game-stage-mobile \.hud-line \{\n {4}position: absolute;\n {4}left: calc\(50% \+ ([\d.]+)rem\);/m', $page, $left);
    expect(16 * (float) ($left[1] ?? 0))->toBeGreaterThan((float) ($map[1] ?? 1000) / 2);
});

it('стъпка 7 W7.8: „Мокро“ се предлага само с новата графика, а запазен избор я чака', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    $settings = gamePageFile('Components/Game/GamePrestartSettings.vue');

    // Without visuals v2 the spray is loose grey discs (the flag-off path stays as
    // it was). The saved 'wet' is kept, but reaches no game: its three readers.
    expect($page)->toContain("weather: visualsV2.value && typeof instance.setWeather === 'function',")
        ->and($page)->toContain("weather: visualsV2.value ? settings.value.weather : 'dry',")
        ->and($page)->toMatch('/if \(instance && gameApi\.value\.weather\) \{\s*instance\.setWeather\(settings\.value\.weather\);/')
        ->and(substr_count($page, 'settings.value.weather'))->toBe(3)
        ->and($settings)->toMatch('/<div v-if="gameApi\.weather">\s*<span [^>]*>Условия<\/span>.*?\{ v: \'wet\', l: \'Мокро\' \}/s')
        ->and(substr_count($settings, "'Мокро'"))->toBe(1);
});

it('стъпка 7 W7.7: подсказките за кокпита казват вярното за избрания волан', function () {
    $settings = gamePageFile('Components/Game/GamePrestartSettings.vue');

    // „Цял волан“ keeps its size whatever the field of view (cockpit.js FULL); only
    // „Близък“ grows as the field narrows.
    expect($settings)->toContain("По-малко — {{ wheelFramingValue === 'full' ? 'по-едър път (воланът остава цял)' : 'по-едри волан и път' }}; повече — по-широка периферия.")
        ->and($settings)->toContain('<span class="block text-sm font-bold text-zinc-100">Ефекти по визьора</span>')
        ->and($settings)->toContain('<span class="block text-[11px] leading-snug text-zinc-400">Мръсотия, капки и смяна на фолиото.</span>');
});

it('браузър без dvh: диалозите остават в екрана, а педалите и воланът пазят височината си', function () {
    $page = gamePageFile('Pages/Game/Index.vue');
    $styles = substr($page, (int) strrpos($page, '<style>'));

    expect(preg_match('/@supports not \(height: 1dvh\) \{(.*?)\n\}/s', $styles, $fallback))->toBe(1);

    // Unscoped, so that it reaches the result, the podium and the steering pad as well.
    expect($fallback[1])->toMatch('/\.game-dialog-layer > \.game-dialog-panel \{\s*max-height: 100%;/')
        ->and($fallback[1])->toMatch('/\.mobile-pedal-button,\s*\.steer-half \{\s*height: clamp\(3\.75rem, 20vh, 5rem\);/')
        ->and($fallback[1])->toMatch('/\.mobile-recenter \{\s*min-height: clamp\(3\.75rem, 20vh, 5rem\);/');
    // Each of the three dialogs is a panel right inside its layer.
    foreach (['Pages/Game/Index.vue', 'Components/Game/GameResultDialog.vue', 'Components/Game/GamePodiumDialog.vue'] as $file) {
        expect(gamePageFile($file))->toMatch('/class="game-dialog-layer [^"]*"[^>]*>\s*<div\b[^>]*class="game-dialog-panel [^"]*max-h-\[calc\(100dvh-1rem\)\]/');
    }
});
