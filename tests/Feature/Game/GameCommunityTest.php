<?php

declare(strict_types=1);

use App\Models\GameLapRecord;
use App\Models\Race;
use App\Models\User;
use App\Services\Badges\BadgeService;
use App\Services\Game\WeekTrackResolver;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Queue;

beforeEach(function () {
    config(['features.game' => true]);
    Queue::fake();
    Cache::flush(); // week-track кешът не бива да пренася между тестовете
});

it('класацията на пистата на уикенда носи седмична подредба', function () {
    Race::factory()->create([
        'jolpica_id' => 'monza',
        'circuit' => 'Autodromo Nazionale di Monza',
        'race_datetime_utc' => now()->addDays(2),
    ]);

    $veteran = User::factory()->create(['name' => 'Ветерана']);
    $rookie = User::factory()->create(['name' => 'Новака']);

    // Старо (по-бързо) време отпреди седмицата — брои се само в „Всички".
    GameLapRecord::factory()->for($veteran)->create([
        'lap_ms' => 88000,
        'created_at' => now()->subDays(30),
    ]);
    GameLapRecord::factory()->for($rookie)->create(['lap_ms' => 92000]);

    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonPath('top.0.name', 'Ветерана')
        ->assertJsonPath('weekly.0.name', 'Новака')
        ->assertJsonCount(1, 'weekly');
});

it('класацията на друга писта е без седмичен блок', function () {
    Race::factory()->create([
        'jolpica_id' => 'monza',
        'circuit' => 'Autodromo Nazionale di Monza',
        'race_datetime_utc' => now()->addDays(2),
    ]);

    $this->getJson('/game/leaderboard/spa')
        ->assertOk()
        ->assertJsonPath('weekly', null);
});

it('класацията на следващата писта е без седмичен блок, докато седмицата ѝ не е започнала', function () {
    // Gap week: the next game-track race is 10 days away, so its week opens
    // in 6 days. The board must show the all-time times, not an empty week.
    Race::factory()->create([
        'jolpica_id' => 'monza',
        'circuit' => 'Autodromo Nazionale di Monza',
        'race_datetime_utc' => now()->addDays(10),
    ]);
    GameLapRecord::factory()->for(User::factory()->create())->create(['lap_ms' => 92000]);

    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonPath('weekly', null)
        ->assertJsonCount(1, 'top');
});

it('седмичният блок се появява точно когато седмицата на пистата започне', function () {
    $race = Race::factory()->create([
        'jolpica_id' => 'monza',
        'circuit' => 'Autodromo Nazionale di Monza',
        'race_datetime_utc' => now()->addDays(10)->setTime(13, 0),
    ]);
    $weekStart = $race->race_datetime_utc->copy()
        ->subDays(WeekTrackResolver::WEEK_LEAD_DAYS)
        ->startOfDay();

    $this->travelTo($weekStart->copy()->subSecond());
    $this->getJson('/game/leaderboard/monza')->assertJsonPath('weekly', null);

    $this->travelTo($weekStart);
    $this->getJson('/game/leaderboard/monza')->assertJsonPath('weekly', []);
});

it('публичният профил носи статистика от играта', function () {
    $user = User::factory()->create();
    GameLapRecord::factory()->for($user)->create(['lap_ms' => 91000]);
    GameLapRecord::factory()->for($user)->create(['track_slug' => 'spa', 'lap_ms' => 165000]);

    $this->get("/profiles/{$user->id}")
        ->assertOk()
        ->assertInertia(fn ($page) => $page
            ->where('game.tracks_played', 2)
            ->where('game.firsts', 2));
});

it('валидирана обиколка присъжда значките от играта', function () {
    // No seeder on purpose: the badge rows come from the
    // sync_badge_definitions migration, exactly as on production.
    $user = User::factory()->create();
    // Read the shipped ghost, so that rebuilding the ghosts never breaks this test.
    $officialGhost = json_decode((string) file_get_contents(public_path('game-ghosts/monza.json')), true, 8, JSON_THROW_ON_ERROR);
    $record = GameLapRecord::factory()->for($user)->create([
        'track_slug' => 'monza',
        // A second faster than the official ghost (Чичо Падок).
        'lap_ms' => (int) $officialGhost['lapMs'] - 1000,
        'verify_status' => 'verified',
    ]);

    app(BadgeService::class)->evaluateForGameLap($record);

    $slugs = $user->badges()->pluck('slug')->all();

    expect($slugs)->toContain('game-first-lap')
        ->toContain('game-beat-official')
        ->toContain('game-track-record');
});

it('седмичната команда поставя постове в каналната опашка', function () {
    $race = Race::factory()->create([
        'jolpica_id' => 'monza',
        'circuit' => 'Autodromo Nazionale di Monza',
        'race_datetime_utc' => now()->addDays(2),
    ]);

    $this->artisan('game:weekly-channel', ['--mode' => 'open'])
        ->assertSuccessful();

    $this->assertDatabaseHas('channel_posts', [
        'kind' => 'game_challenge',
        'subject_id' => $race->id,
    ]);

    // Резултати: има карал тази седмица → пост + значка на победителя. The
    // wrap reads only laps the server replay has verified.
    $winner = User::factory()->create();
    GameLapRecord::factory()->for($winner)->create(['lap_ms' => 90000, 'verify_status' => 'verified']);

    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])
        ->assertSuccessful();

    $this->assertDatabaseHas('channel_posts', [
        'kind' => 'game_results',
        'subject_id' => $race->id,
    ]);
    expect($winner->badges()->pluck('slug'))->toContain('game-week-winner');
});
