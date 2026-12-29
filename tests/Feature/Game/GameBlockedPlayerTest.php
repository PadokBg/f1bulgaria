<?php

declare(strict_types=1);

use App\Models\ChannelPost;
use App\Models\GameLapRecord;
use App\Models\GameRaceRecord;
use App\Models\Race;
use App\Models\User;
use App\Services\Game\GameWeekPromo;
use App\Services\Game\LeaderboardService;
use App\Services\Game\RaceLeaderboardService;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Queue;
use Inertia\Testing\AssertableInertia as Assert;

/*
 * „Блокирай“ in the panel (users.banned_at) takes a player off every board of
 * the game at once; lifting the block brings everything back.
 */
beforeEach(function () {
    config(['features.game' => true]);
    Queue::fake();
    Cache::flush();
    $this->travelTo('2027-01-14 12:00:00');

    $this->race = Race::factory()->create(['jolpica_id' => 'monza', 'circuit' => 'Monza', 'race_datetime_utc' => '2027-01-17 13:00:00']);
    $this->rude = User::factory()->create(['name' => 'Обида']);
    $this->honest = User::factory()->create(['name' => 'Иван Петров']);

    foreach ([[$this->rude, 80000, 300000], [$this->honest, 90000, 330000]] as [$player, $lapMs, $totalMs]) {
        GameLapRecord::factory()->for($player)->verified()->create([
            'track_slug' => 'monza', 'lap_ms' => $lapMs, 'sector1_ms' => 20000, 'sector2_ms' => 30000, 'sector3_ms' => $lapMs - 50000, 'ghost_frames' => 'x',
        ]);
        GameRaceRecord::factory()->for($player)->create(['track_slug' => 'monza', 'total_ms' => $totalMs, 'ghost_frames' => 'x']);
    }
    GameRaceRecord::factory()->for($this->rude)->board('novak', 1)->create(['track_slug' => 'monza', 'total_ms' => 100000]);
});

/** Everything of the game that shows or counts a player, read once more. */
function gameWithoutCaches(): GameWeekPromo
{
    Cache::flush();
    app()->forgetInstance(GameWeekPromo::class);

    return app(GameWeekPromo::class);
}

it('takes a blocked player off every board, and lifting the block brings him back', function () {
    $laps = app(LeaderboardService::class);
    $races = app(RaceLeaderboardService::class);

    foreach ([true, false] as $blocked) {
        $this->rude->update(['banned_at' => $blocked ? now() : null]);
        $players = $blocked ? [$this->honest->id] : [$this->rude->id, $this->honest->id];
        $board = $this->getJson('/game/leaderboard/monza')->assertOk();

        expect($board->json('top.*.user_id'))->toBe($players)
            ->and($board->json('weekly.*.user_id'))->toBe($players)
            ->and($board->json('race_top.*.user_id'))->toBe($players)
            ->and($board->json('total'))->toBe(count($players))
            ->and($board->json('bests.lap_ms'))->toBe($blocked ? 90000 : 80000)
            ->and($board->json('bests.sectors_ms.2'))->toBe($blocked ? 40000 : 30000)
            ->and($board->json('race_boards.champion-3'))->toBe(count($players))
            ->and($board->json('race_boards.novak-1'))->toBe($blocked ? 0 : 1);

        // The ranks agree with the lists.
        expect($laps->preview('monza', 85000)['rank'])->toBe($blocked ? 1 : 2)
            ->and($laps->profileStats($this->honest)['firsts'])->toBe($blocked ? 1 : 0)
            ->and($races->headlineBoard('monza'))->toBe(['level' => 'champion', 'laps' => 3]);

        // Nobody is offered a duel with him.
        $this->getJson("/game/ghost/monza/{$this->rude->id}")->assertStatus($blocked ? 404 : 200);
        $this->getJson("/game/race-ghost/monza/{$this->rude->id}")->assertStatus($blocked ? 404 : 200);

        $promo = gameWithoutCaches()->current();
        expect(array_column($promo['solo_top'], 'user_id'))->toBe($players)
            ->and($promo['race_winner']['user_id'])->toBe($players[0]);
        $this->get('/')->assertInertia(fn (Assert $page) => $page
            ->where('gameTeaser.solo_top', fn ($top): bool => collect($top)->pluck('user_id')->all() === $players));
    }

    // His laps were only out of sight.
    expect(GameLapRecord::query()->whereBelongsTo($this->rude)->count())->toBe(1);
});

it('leaves a blocked player out of the Monday post and its badge', function () {
    $this->rude->update(['banned_at' => now()]);
    $this->travelTo('2027-01-18 08:00:00');

    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    $body = ChannelPost::query()->where('kind', 'game_results')->where('subject_id', $this->race->id)->sole()->body;

    expect($body)->toContain('🥇 Иван П. — <b>1:30.000</b>')
        ->toContain('Иван П. — <b>5:30.000</b>')
        ->not->toContain('Обида')
        ->and($this->honest->badges()->pluck('slug')->all())->toContain('game-week-winner')
        ->and($this->rude->badges()->count())->toBe(0);
});

it('saves no lap and no race of a blocked player who is still signed in', function () {
    $this->actingAs($this->rude);
    $versions = ['sim_version' => (int) config('game.sim_version')];
    $lap = ['track' => 'monza', 'lap_ms' => 90000, 'sectors' => [30000, 30000, 30000], 'trace' => 'x', ...$versions];
    $race = ['track' => 'monza', 'race_ms' => 360000, 'penalties' => 0, 'position' => 3, 'trace' => 'x', 'race_version' => (int) config('game.race_version'), ...$versions];
    $laps = GameLapRecord::query()->count();
    $races = GameRaceRecord::query()->count();

    $this->rude->update(['banned_at' => now()]);
    $this->postJson('/game/lap', $lap)->assertForbidden();
    $this->postJson('/game/race', $race)->assertForbidden();

    expect(GameLapRecord::query()->count())->toBe($laps)
        ->and(GameRaceRecord::query()->count())->toBe($races);
    Queue::assertNothingPushed();

    $this->rude->update(['banned_at' => null]);
    $this->postJson('/game/lap', $lap)->assertOk();
    $this->postJson('/game/race', $race)->assertOk();
});
