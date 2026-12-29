<?php

declare(strict_types=1);

use App\Console\Commands\GenerateSitemapCommand;
use App\Models\Badge;
use App\Models\GameLapRecord;
use App\Models\GameRaceRecord;
use App\Models\Race;
use App\Models\User;
use App\Services\Badges\BadgeService;
use App\Services\Game\GameAccess;
use App\Services\Game\GameWeekPromo;
use App\Services\Game\LeaderboardService;
use App\Services\Game\RaceLeaderboardService;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Route;
use Illuminate\Testing\TestResponse;
use Inertia\Testing\AssertableInertia as Assert;
use Symfony\Component\Process\Process;

/*
 * The game's three states (App\Services\Game\GameAccess): open, announced
 * (locked: admins only, everybody else gets the announcement) and off (404).
 */

const LOCK_OPENS_AT = '2027-01-11T10:30';

beforeEach(function () {
    Queue::fake();
    Cache::flush();
    config(['app.admin_access_key' => '', 'features.tsolov' => false]);
    $this->travelTo('2026-12-30 08:30:00');
});

function gameState(string $state): void
{
    config(match ($state) {
        'open' => ['features.game' => true, 'features.game_opens_at' => LOCK_OPENS_AT],
        'announced' => ['features.game' => false, 'features.game_opens_at' => LOCK_OPENS_AT],
        'off' => ['features.game' => false, 'features.game_opens_at' => null],
    });
}

function lockVisitor(string $who): ?User
{
    return match ($who) {
        'guest' => null,
        'player' => User::factory()->create(),
        'banned player' => User::factory()->create(['banned_at' => now()]),
        'banned admin' => User::factory()->create(['is_admin' => true, 'banned_at' => now()]),
        'admin' => User::factory()->create(['is_admin' => true]),
    };
}

/**
 * Every endpoint of the game: [method, path, payload]. `auth` marks the ones
 * a guest cannot use even when the game is open.
 *
 * @return array<string, array{method: string, path: string, payload: array<string, mixed>, auth: bool}>
 */
function gameEndpoints(): array
{
    $lap = [
        'track' => 'monza', 'lap_ms' => 90000, 'sectors' => [30000, 30000, 30000],
        'trace' => sprintf('{"v":%d,"inputs":"AAAA"}', config('game.sim_version')), 'sim_version' => (int) config('game.sim_version'),
    ];
    $race = [
        'track' => 'monza', 'race_ms' => 360000, 'penalties' => 0, 'position' => 3,
        'trace' => sprintf('{"v":%d,"rv":%d,"opponents":5,"inputs":"AAAA"}', config('game.sim_version'), config('game.race_version')),
        'sim_version' => (int) config('game.sim_version'), 'race_version' => (int) config('game.race_version'),
    ];

    return [
        'game.leaderboard' => ['method' => 'GET', 'path' => '/game/leaderboard/monza', 'payload' => [], 'auth' => false],
        'game.ghost' => ['method' => 'GET', 'path' => '/game/ghost/monza/1', 'payload' => [], 'auth' => false],
        'game.race-ghost' => ['method' => 'GET', 'path' => '/game/race-ghost/monza/1', 'payload' => [], 'auth' => false],
        'game.lap.store' => ['method' => 'POST', 'path' => '/game/lap', 'payload' => $lap, 'auth' => true],
        'game.lap.preview' => ['method' => 'POST', 'path' => '/game/lap/preview', 'payload' => ['track' => 'monza', 'lap_ms' => 90000], 'auth' => false],
        'game.race.store' => ['method' => 'POST', 'path' => '/game/race', 'payload' => $race, 'auth' => true],
        'game.session.store' => ['method' => 'POST', 'path' => '/game/session', 'payload' => ['track' => 'monza', 'device' => 'desktop', 'mode' => 'solo'], 'auth' => true],
        'game.session.events' => ['method' => 'POST', 'path' => '/game/session/1/events', 'payload' => [], 'auth' => true],
        'game.visit.store' => ['method' => 'POST', 'path' => '/game/visit', 'payload' => ['kind' => 'view'], 'auth' => false],
        'game.feedback.store' => ['method' => 'POST', 'path' => '/game/feedback', 'payload' => [], 'auth' => true],
        'game.failure.store' => ['method' => 'POST', 'path' => '/game/failure', 'payload' => [], 'auth' => false],
    ];
}

function callGameEndpoint(string $name): TestResponse
{
    $endpoint = gameEndpoints()[$name];

    return test()->json($endpoint['method'], $endpoint['path'], $endpoint['payload']);
}

it('has every route of the game behind the lock', function () {
    $named = collect(Route::getRoutes()->getRoutes())
        ->filter(fn ($route): bool => $route->uri() === 'game' || str_starts_with($route->uri(), 'game/'));

    foreach ($named as $route) {
        expect($route->gatherMiddleware())->toContain('game.lock', 'game.announcement', 'feature:game');
    }

    expect($named->map(fn ($route) => $route->getName())->sort()->values()->all())
        ->toBe(collect([...array_keys(gameEndpoints()), 'game', 'game.save-lap'])->sort()->values()->all());
});

// --- /game itself -----------------------------------------------------------

it('answers /game in each state for each visitor', function (string $state, string $who, ?string $component) {
    gameState($state);
    $user = lockVisitor($who);
    $response = ($user !== null ? $this->actingAs($user) : $this)->get('/game');

    if ($component === null) {
        $response->assertNotFound();

        return;
    }

    $response->assertOk()->assertInertia(fn (Assert $page) => $page->component($component));
})->with([
    ['open', 'guest', 'Game/Index'],
    ['open', 'player', 'Game/Index'],
    ['open', 'admin', 'Game/Index'],
    ['open', 'banned player', 'Game/Index'],
    ['announced', 'guest', 'Game/Announcement'],
    ['announced', 'player', 'Game/Announcement'],
    ['announced', 'banned player', 'Game/Announcement'],
    ['announced', 'banned admin', 'Game/Announcement'],
    ['announced', 'admin', 'Game/Index'],
    ['off', 'guest', null],
    ['off', 'player', null],
    ['off', 'admin', null],
    ['off', 'banned player', null],
]);

it('shows the announcement on every link into the game', function (string $url) {
    gameState('announced');

    $this->get($url)->assertOk()->assertInertia(fn (Assert $page) => $page->component('Game/Announcement'));
})->with([
    'a circuit' => '/game?track=monza&src=circuit',
    'a challenge' => '/game?track=monza&rival=1',
    'a mail' => '/game?track=baku&utm_source=newsletter&utm_medium=email',
    'an unknown track' => '/game?track=nope',
]);

it('leads the sign-in detour to the announcement instead of the login page', function (string $who) {
    gameState('announced');
    $user = lockVisitor($who);

    ($user !== null ? $this->actingAs($user) : $this)->get('/game/save-lap')->assertRedirect(route('game'));
})->with(['guest', 'player', 'banned player']);

it('tells only the admin that the game is locked', function () {
    gameState('announced');

    $this->actingAs(lockVisitor('admin'))->get('/game')
        ->assertInertia(fn (Assert $page) => $page->where('gameLock.dateLabel', '11 януари в 10:30 ч.'));
});

it('has no lock note once the game is open', function () {
    gameState('open');

    $this->actingAs(lockVisitor('admin'))->get('/game')
        ->assertInertia(fn (Assert $page) => $page->missing('gameLock'));
});

// --- The endpoints ----------------------------------------------------------

it('closes every endpoint while the game is announced', function (string $who) {
    gameState('announced');
    $user = lockVisitor($who);

    if ($user !== null) {
        $this->actingAs($user);
    }

    foreach (array_keys(gameEndpoints()) as $name) {
        expect(callGameEndpoint($name)->getStatusCode())->toBe(404, $name);
    }

    expect(GameLapRecord::query()->count() + GameRaceRecord::query()->count())->toBe(0);
})->with(['guest', 'player', 'banned player', 'banned admin']);

it('sends a guest who posts from a plain form a 404 too, not the login page', function () {
    gameState('announced');

    $this->post('/game/lap', gameEndpoints()['game.lap.store']['payload'])->assertNotFound();
});

it('gives the admin every endpoint exactly as when the game is open', function () {
    $this->actingAs(lockVisitor('admin'));

    foreach (array_keys(gameEndpoints()) as $name) {
        gameState('open');
        $open = callGameEndpoint($name)->getStatusCode();
        gameState('announced');
        $locked = callGameEndpoint($name)->getStatusCode();

        expect($locked)->toBe($open, $name);

        // User 1 has no ghosts and there is no session 1: a 404 of their own in both states.
        if (! in_array($name, ['game.ghost', 'game.race-ghost', 'game.session.events'], true)) {
            expect($locked)->not->toBe(404, $name)->not->toBe(403, $name);
        }

        if (in_array($name, ['game.leaderboard', 'game.lap.store', 'game.lap.preview', 'game.race.store', 'game.session.store'], true)) {
            expect($locked)->toBeLessThan(300, $name);
        }
    }
});

it('keeps the flag alone as it was: off is off for everybody', function (string $who) {
    gameState('off');
    $user = lockVisitor($who);

    if ($user !== null) {
        $this->actingAs($user);
    }

    foreach (gameEndpoints() as $name => $endpoint) {
        // The auth middleware answers a guest before the flag does, as before the lock existed.
        $guestBehindAuth = $user === null && $endpoint['auth'];

        expect(callGameEndpoint($name)->getStatusCode())->toBe($guestBehindAuth ? 401 : 404, $name);
    }
})->with(['guest', 'player', 'admin']);

it('sends a guest from the save-lap detour to sign in when the game is off or open', function (string $state) {
    gameState($state);

    $this->get('/game/save-lap')->assertRedirect(route('login'));
})->with(['open', 'off']);

// --- The moment -------------------------------------------------------------

it('reads the moment as Sofia time', function (string $value) {
    config(['features.game' => false, 'features.game_opens_at' => $value]);

    expect(app(GameAccess::class)->opensAt()?->toIso8601String())->toBe('2027-01-11T08:30:00+00:00')
        ->and(app(GameAccess::class)->isAnnounced())->toBeTrue();
})->with(['2027-01-11T10:30', '2027-01-11 10:30', ' 2027-01-11 10:30:00 ', '2027-01-11T08:30:00Z', '2027-01-11T10:30:00+02:00']);

it('stays plainly off with a moment it cannot read', function (mixed $value) {
    config(['features.game' => false, 'features.game_opens_at' => $value]);

    expect(app(GameAccess::class)->isAnnounced())->toBeFalse();
    $this->actingAs(lockVisitor('admin'))->get('/game')->assertNotFound();
})->with([null, '', 'tomorrow', '11.01.2027 10:30', '2027-01-11', '2027-13-45T10:30', '2027-02-30T10:30', '2027-01-11T24:30', true]);

it('opens only with a clear yes in the .env', function (string $value, bool $opens) {
    $before = $_SERVER['FEATURE_GAME'] ?? null;
    $_SERVER['FEATURE_GAME'] = $value;

    try {
        expect((require config_path('features.php'))['game'])->toBe($opens);
    } finally {
        if ($before === null) {
            unset($_SERVER['FEATURE_GAME']);
        } else {
            $_SERVER['FEATURE_GAME'] = $before;
        }
    }
})->with([
    ['true', true], ['TRUE', true], ['1', true], ['true ', true],
    ['false', false], ['false ', false], ['0', false], ['off', false], ['no', false], ['', false], ['maybe', false],
]);

it('never opens by itself: after the moment the page only says it is about to', function () {
    gameState('announced');
    $this->travelTo('2027-01-11 08:31:00');

    $this->get('/game')->assertOk()->assertInertia(fn (Assert $page) => $page
        ->component('Game/Announcement')
        ->where('announcement.opensAtMs', 1799656200000)
        ->where('announcement.serverNowMs', 1799656260000));
    $this->getJson('/game/leaderboard/monza')->assertNotFound();
});

it('opens with the flag alone, before or after the moment', function (string $now) {
    $this->travelTo($now);
    gameState('open');

    $this->get('/game')->assertOk()->assertInertia(fn (Assert $page) => $page->component('Game/Index'));
    $this->getJson('/game/leaderboard/monza')->assertOk();
})->with(['2027-01-10 12:00:00', '2027-01-11 08:30:00', '2027-03-01 12:00:00']);

it('survives config:cache', function () {
    $features = require base_path('config/features.php');

    // What config:cache does with it: var_export, then require.
    expect(eval('return '.var_export($features, true).';'))->toBe($features)
        ->and($features)->toHaveKey('game_opens_at');
});

// --- The page ---------------------------------------------------------------

it('gives the page the server clock, the date in words and pictures that exist', function () {
    gameState('announced');

    $this->get('/game')->assertInertia(fn (Assert $page) => $page
        ->component('Game/Announcement')
        ->where('announcement.name', 'Игра')
        ->where('announcement.serverNowMs', now()->getTimestampMs())
        ->where('announcement.opensAtMs', 1799656200000)
        ->where('announcement.dayLabel', '11 януари')
        ->where('announcement.dateLabel', '11 януари в 10:30 ч.')
        ->where('announcement.dateLong', '11 януари 2027 г. в 10:30 ч. българско време')
        ->where('announcement.trackCount', 24)
        ->has('announcement.pictures', 2)
        ->has('announcement.pictures.0', fn (Assert $picture) => $picture
            ->where('src', fn (string $src): bool => is_file(public_path((string) strtok($src, '?'))))
            ->where('srcset', fn (string $srcset): bool => substr_count($srcset, '.webp?v=') === 3)
            ->has('alt'))
        ->missing('tracks')
        ->missing('lobbyAssets')
        ->missing('gameLock'));
});

it('keeps what loads before the fold under 250 KB', function () {
    expect(filesize(public_path('images/game-announcement/hero-1600.webp')))->toBeLessThan(250 * 1024);
});

it('stays indexable at /game with a share card of its own', function (string $url) {
    gameState('announced');
    config(['app.url' => 'https://padok.bg']);

    $head = (string) strstr((string) $this->get($url)->assertOk()->getContent(), '</head>', true);

    expect($head)->toContain('<title>Новата версия на играта идва на 11 януари — Падок</title>')
        ->toContain('property="og:title" content="Новата версия на играта идва на 11 януари"')
        ->toContain('images/og-game-announcement.jpg?v=')
        ->toContain('property="og:image:width" content="1200"')
        ->toContain('rel="canonical" href="https://padok.bg/game"')
        // One card of the announcement for Facebook to forget, not one a track.
        ->toContain('property="og:url" content="https://padok.bg/game"')
        ->toContain('Отваряме на 11 януари в 10:30 ч. Истински писти')
        ->not->toContain('noindex')
        ->not->toContain('Карай Монца');

    preg_match_all('/(?:og:title|og:image:alt|twitter:title|og:site_name)" content="([^"]*)"/u', $head, $brand);
    expect(implode(' ', $brand[1]))->not->toMatch('/F1|Формула/u');
})->with(['/game', '/game?track=monza']);

it('counts down on the server clock and looks for the opening without hammering', function () {
    $process = new Process([
        (string) config('game.validator.node', 'node'),
        base_path('scripts/game/opening-countdown-selftest.mjs'),
    ]);
    $process->setTimeout(60)->run();

    expect($process->getOutput())->toContain('opening-countdown: OK', $process->getErrorOutput());
});

// --- Links to the game ------------------------------------------------------

it('keeps the plain links to /game while it has a page', function (string $state, bool $linked) {
    gameState($state);
    $html = (string) $this->get('/calendar')->assertOk()->getContent();
    preg_match('#<noscript>(.*?)</noscript>#s', $html, $noscript);

    expect(str_contains($noscript[1] ?? '', route('game')))->toBe($linked)
        ->and(app(GenerateSitemapCommand::class)->urls()->contains(route('game')))->toBe($linked);

    // The menu and the footer show „Игра“ from this prop.
    $this->get('/calendar')->assertInertia(fn (Assert $page) => $page
        ->where('features.game', $linked)
        ->missing('features.game_opens_at'));
})->with([['open', true], ['announced', true], ['off', false]]);

it('keeps the promos quiet for players and shows them to the admin', function () {
    $race = Race::factory()->create(['jolpica_id' => 'monza', 'circuit' => 'Monza', 'race_datetime_utc' => now()->addDays(3)]);
    gameState('announced');

    foreach ([null, lockVisitor('player')] as $user) {
        $visitor = $user !== null ? $this->actingAs($user) : $this;
        $visitor->get('/')->assertInertia(fn (Assert $page) => $page->where('gameTeaser', null));
        $visitor->get(route('races.show', $race))->assertInertia(fn (Assert $page) => $page->where('gameTrack', null));
    }

    $this->actingAs(lockVisitor('admin'))->get('/')->assertInertia(fn (Assert $page) => $page->where('gameTeaser.slug', 'monza'));
});

it('has a strip on the home page for everybody who cannot open the game yet', function (string $who) {
    gameState('announced');
    $user = lockVisitor($who);

    ($user !== null ? $this->actingAs($user) : $this)->get('/')->assertInertia(fn (Assert $page) => $page
        ->where('gameAnnouncement.name', 'Игра')
        ->where('gameAnnouncement.dayLabel', '11 януари')
        ->where('gameAnnouncement.trackCount', count(config('game.tracks')))
        ->where('gameAnnouncement.url', '/game?src=home'));
})->with(['guest', 'player', 'banned admin']);

it('has no strip on the home page once there is nothing ahead', function (string $state, string $who, string $now) {
    $this->travelTo($now);
    gameState($state);
    $user = lockVisitor($who);

    ($user !== null ? $this->actingAs($user) : $this)->get('/')
        ->assertInertia(fn (Assert $page) => $page->where('gameAnnouncement', null));
})->with([
    'admin' => ['announced', 'admin', '2026-12-30 08:30:00'],
    'the moment has come' => ['announced', 'guest', '2027-01-11 08:30:00'],
    'open' => ['open', 'guest', '2027-01-12 08:30:00'],
    'off' => ['off', 'guest', '2026-12-30 08:30:00'],
]);

it('keeps the commands quiet although an opening is announced', function (string $command) {
    Mail::fake();
    User::factory()->create();
    Race::factory()->create(['jolpica_id' => 'monza', 'circuit' => 'Monza', 'race_datetime_utc' => now()->addDays(3)]);
    gameState('announced');

    $this->artisan($command)->expectsOutputToContain('изключена');

    Mail::assertNothingOutgoing();
})->with([
    'padok:announce-game', 'padok:announce-game-engine', 'padok:announce-game-news', 'padok:announce-game-update',
    'game:weekly-channel --mode=open', 'game:weekly-channel --mode=wrap',
]);

// --- The admin's laps -------------------------------------------------------

it('counts the admin laps and races from the lock only until the opening', function () {
    $player = User::factory()->create();
    GameLapRecord::factory()->verified()->for($player)->create(['track_slug' => 'monza', 'lap_ms' => 95000]);
    $admin = lockVisitor('admin');
    gameState('announced');

    $this->actingAs($admin);
    callGameEndpoint('game.lap.store')->assertOk()->assertJsonPath('rank', 1);
    callGameEndpoint('game.race.store')->assertOk()->assertJsonPath('rank', 1);
    callGameEndpoint('game.leaderboard')->assertJsonPath('top.0.lap_ms', 90000)->assertJsonPath('user_bests.lap_ms', 90000);

    expect(GameLapRecord::query()->where('driven_locked', true)->count())->toBe(1)
        ->and(GameRaceRecord::query()->where('driven_locked', true)->count())->toBe(1);

    gameState('open');

    $board = $this->getJson('/game/leaderboard/monza')->assertOk();
    $board->assertJsonPath('top.0.lap_ms', 95000)->assertJsonCount(1, 'top')->assertJsonCount(0, 'race_top')
        ->assertJsonPath('total', 1)->assertJsonPath('user_bests.lap_ms', null);
    expect(app(LeaderboardService::class)->profileStats($admin)['tracks_played'])->toBe(0)
        ->and(app(RaceLeaderboardService::class)->boardCounts('monza'))->each->toBe(0);

    // A lap after the opening counts like anybody's.
    callGameEndpoint('game.lap.store')->assertOk()->assertJsonPath('rank', 1);
    expect(GameLapRecord::query()->latest('id')->value('driven_locked'))->toBeFalse();
});

it('serves nothing from the lock out of the caches after the opening', function () {
    Race::factory()->create(['jolpica_id' => 'monza', 'circuit' => 'Monza', 'race_datetime_utc' => now()->addDays(3)]);
    $admin = lockVisitor('admin');
    gameState('announced');
    $this->actingAs($admin);
    callGameEndpoint('game.lap.store')->assertOk();

    // The admin's visits fill the promo and lobby caches with his own lap.
    expect(app(GameWeekPromo::class)->current()['first_time_free'])->toBeFalse()
        ->and(app(GameWeekPromo::class)->forTrack('monza')['first_time_free'])->toBeFalse();
    $this->get('/game')->assertInertia(fn (Assert $page) => $page->where('freeTracks', fn ($slugs): bool => ! collect($slugs)->contains('monza')));

    gameState('open');

    expect(app(GameWeekPromo::class)->current()['first_time_free'])->toBeTrue()
        ->and(app(GameWeekPromo::class)->current()['solo_top'])->toBe([])
        ->and(app(GameWeekPromo::class)->forTrack('monza')['first_time_free'])->toBeTrue();
    $this->get('/game')->assertInertia(fn (Assert $page) => $page->where('freeTracks', fn ($slugs): bool => collect($slugs)->contains('monza')));
});

it('gives no badge for a lap from the lock', function () {
    $admin = lockVisitor('admin');
    Badge::query()->firstOrCreate(['slug' => 'game-first-lap'], ['name' => 'x', 'description' => 'x', 'icon' => 'x']);
    gameState('announced');
    $lap = GameLapRecord::factory()->verified()->for($admin)->create(['track_slug' => 'monza', 'lap_ms' => 60000, 'driven_locked' => true]);

    expect(app(BadgeService::class)->evaluateForGameLap($lap))->toBe(0)
        ->and(app(BadgeService::class)->awardTrackRecordHolders('monza'))->toBe(0)
        ->and($admin->badges()->count())->toBe(0);
});

it('lets a player keep the record badge although an admin was faster in the lock', function () {
    $player = User::factory()->create();
    Badge::query()->firstOrCreate(['slug' => 'game-track-record'], ['name' => 'x', 'description' => 'x', 'icon' => 'x']);
    gameState('announced');
    GameLapRecord::factory()->verified()->for(lockVisitor('admin'))->create(['track_slug' => 'monza', 'lap_ms' => 60000, 'driven_locked' => true]);
    $lap = GameLapRecord::factory()->verified()->for($player)->create(['track_slug' => 'monza', 'lap_ms' => 95000]);

    app(BadgeService::class)->evaluateForGameLap($lap);

    expect($player->badges()->pluck('slug')->all())->toContain('game-track-record');
});

it('does not cost the admin the ghost of a lap that counts after the opening', function () {
    $admin = lockVisitor('admin');
    gameState('announced');
    $counted = GameLapRecord::factory()->verified()->for($admin)->create(['track_slug' => 'monza', 'lap_ms' => 95000, 'ghost_frames' => 'old']);
    $locked = GameLapRecord::factory()->verified()->for($admin)->create(['track_slug' => 'monza', 'lap_ms' => 90000, 'ghost_frames' => 'new', 'driven_locked' => true]);

    GameLapRecord::pruneGhostFrames($admin->id, 'monza');

    expect($counted->refresh()->ghost_frames)->toBe('old')
        ->and($locked->refresh()->ghost_frames)->toBe('new')
        ->and(app(LeaderboardService::class)->ghostOf($admin->id, 'monza')?->lap_ms)->toBe(90000);

    gameState('open');

    expect(app(LeaderboardService::class)->ghostOf($admin->id, 'monza')?->lap_ms)->toBe(95000);
});
