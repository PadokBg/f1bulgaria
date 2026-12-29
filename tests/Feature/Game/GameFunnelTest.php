<?php

declare(strict_types=1);

use App\Filament\Resources\GamePlayers\Widgets\GameVisitsOverview;
use App\Models\GameFailure;
use App\Models\GameSession;
use App\Models\GameVisit;
use App\Models\User;
use App\Services\Game\GameFunnel;
use Carbon\CarbonImmutable;
use Livewire\Livewire;

/*
 * The funnel shared by the Filament stat and the daily mail: guests from
 * game_visits up to "start", registered players from game_sessions all the
 * way to a valid lap — never the same population twice, never the admin.
 */

beforeEach(function () {
    config(['features.game' => true]);
    $this->travelTo(CarbonImmutable::parse('2026-09-24 12:00:00', 'Europe/Sofia'));
});

/**
 * Two guests open (one also starts), one registered player opens and plays
 * three attempts, a second player only rolls off the line, and the admin
 * sets a valid lap that must not count.
 */
function seedGameFunnel(): void
{
    GameVisit::factory()->create(['visitor_key' => str_repeat('a', 64), 'utm_source' => 'telegram']);
    GameVisit::factory()->mobile()->create(['visitor_key' => str_repeat('a', 64), 'utm_source' => 'telegram']);
    GameVisit::factory()->create(['visitor_key' => str_repeat('b', 64), 'src' => 'home']);
    GameVisit::factory()->start()->create(['visitor_key' => str_repeat('b', 64), 'src' => 'home']);

    $player = User::factory()->create();
    GameVisit::factory()->create(['visitor_key' => str_repeat('c', 64), 'user_id' => $player->id]);
    GameSession::factory()->for($player)->create(['max_speed' => 120, 'max_progress' => 0.2]);
    GameSession::factory()->for($player)->create(['max_speed' => 180, 'max_progress' => 1, 'lap_count' => 1, 'valid_lap_count' => 0, 'invalid_lap_count' => 1]);
    GameSession::factory()->for($player)->create(['max_speed' => 0, 'max_progress' => 0]);

    GameSession::factory()->create(['max_speed' => 12, 'max_progress' => 0.05]);

    $admin = User::factory()->create(['is_admin' => true]);
    GameSession::factory()->for($admin)->create(['max_speed' => 250, 'max_progress' => 1, 'lap_count' => 1, 'valid_lap_count' => 1]);

    // Outside the window: yesterday's guest must not leak into today.
    GameVisit::factory()->create(['visitor_key' => str_repeat('d', 64), 'created_at' => now()->subDay()]);
}

it('брои фунията без да смесва гости, регистрирани и админа', function () {
    seedGameFunnel();

    $today = CarbonImmutable::now('Europe/Sofia');
    $counts = app(GameFunnel::class)->counts($today->startOfDay()->utc(), $today->endOfDay()->utc());

    expect($counts)->toBe([
        'views' => 4,
        'mobile_views' => 1,
        'guest_openers' => 2,
        'user_openers' => 1,
        'guest_starts' => 1,
        'guest_starters' => 1,
        'sessions' => 4,
        'started' => 2,
        'moved' => 2,
        'sector_one' => 1,
        'lapped' => 1,
        'valid' => 0,
    ]);
});

it('групира отварянията по етикет — utm пред src, хора, не зареждания', function () {
    seedGameFunnel();

    $today = CarbonImmutable::now('Europe/Sofia');

    expect(app(GameFunnel::class)->sources($today->startOfDay()->utc(), $today->endOfDay()->utc()))
        ->toBe(['' => 1, 'home' => 1, 'telegram' => 1]);

    // A second person from Telegram moves it to the top.
    GameVisit::factory()->create(['visitor_key' => str_repeat('e', 64), 'utm_source' => 'telegram', 'src' => 'home']);

    expect(app(GameFunnel::class)->sources($today->startOfDay()->utc(), $today->endOfDay()->utc()))
        ->toBe(['telegram' => 2, '' => 1, 'home' => 1]);
});

it('брои грешките, които браузърът е докладвал', function () {
    GameFailure::factory()->count(2)->create();
    GameFailure::factory()->create(['created_at' => now()->subDays(2)]);

    $today = CarbonImmutable::now('Europe/Sofia');

    expect(app(GameFunnel::class)->failures($today->startOfDay()->utc(), $today->endOfDay()->utc()))->toBe(2);
});

it('показва 7-дневната фуния като една статистика в админа', function () {
    $this->actingAs(User::factory()->create(['is_admin' => true]));
    seedGameFunnel();

    $widget = Livewire::test(GameVisitsOverview::class)->assertOk();
    $method = new ReflectionMethod(GameVisitsOverview::class, 'getStats');
    $stats = collect($method->invoke($widget->instance()))->keyBy(fn ($stat): string => $stat->getLabel());

    // 7 days include yesterday's guest: 3 guests + 1 player opened, 1 guest + 2 players started.
    expect($stats['7 дни: фуния']->getValue())->toBe('4 отворили → 3 стартирали')
        ->and($stats['7 дни: фуния']->getDescription())
        ->toBe('Регистрирани: 2 стартирали → 2 потеглили → 1 до С1 → 1 с обиколка → 0 с валидна. Гостите се виждат само до старта; без админа.')
        // The window card tells the same story: the admin's valid-lap run is not an attempt.
        ->and($stats['7 дни: посетители']->getDescription())
        ->toContain('опити: 1 гости · 4 регистрирани (2 души)');
});
