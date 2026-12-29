<?php

declare(strict_types=1);

use App\Jobs\ValidateGameLapJob;
use App\Jobs\ValidateGameRaceJob;
use App\Models\GameLapRecord;
use App\Models\GameRaceRecord;
use App\Models\GameVisit;
use App\Models\User;
use App\Services\Game\GameErrorWords;
use App\Services\Game\LeaderboardService;
use App\Services\Game\NodeReplayRunner;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Bus;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Symfony\Component\Process\Process;

/**
 * The opening of the new game: many people at once, some with a page of the
 * old game still open. A lap in the queue never stays without a verdict, a
 * crowd behind one address is not one person, and a refusal is said in words.
 */
beforeEach(function () {
    config(['features.game' => true, 'queue.default' => 'database']);
    $this->freezeSecond();
});

/** @return array<string, mixed> */
function openingLapPayload(array $over = []): array
{
    return [
        'track' => 'monza',
        'lap_ms' => 90_000,
        'sectors' => [30_000, 30_000, 30_000],
        'trace' => 'x',
        'sim_version' => (int) config('game.sim_version'),
        ...$over,
    ];
}

function workOnce(): void
{
    Artisan::call('queue:work', ['connection' => 'database', '--once' => true, '--sleep' => 0, '--tries' => 3]);
}

// --- The queue ---------------------------------------------------------------

it('replays the next lap of a player whose worker died in the middle of the last one', function (string $job, string $model, string $lock) {
    $this->mock(NodeReplayRunner::class)->shouldReceive('run')->once()->andReturn(null);
    $record = $model::factory()->for(User::factory())->create(['track_slug' => 'monza', 'verify_status' => 'pending', 'input_trace' => '{}']);

    // The dead worker's lock: nobody releases it, it only expires.
    $middleware = (new $job($record->id))->middleware()[0];
    expect($middleware->expiresAfter)
        ->toBeGreaterThan((new $job(1))->timeout)
        ->toBeLessThan((int) config('queue.connections.database.retry_after'));
    Cache::lock($middleware->getLockKey(new $job($record->id)), $middleware->expiresAfter)->get();

    $job::dispatch($record->id);

    for ($second = 0; $second <= 180 && DB::table('jobs')->exists(); $second += 15) {
        workOnce();
        $this->travel(15)->seconds();
    }

    // The fake replay fails, which is a verdict ('error'); 'pending' is none.
    expect($record->refresh()->verify_status)->toBe('error')
        ->and(DB::table('jobs')->count())->toBe(0)
        ->and(DB::table('failed_jobs')->count())->toBe(0);
})->with([
    'lap' => [ValidateGameLapJob::class, GameLapRecord::class, 'game-lap'],
    'race' => [ValidateGameRaceJob::class, GameRaceRecord::class, 'game-race'],
]);

it('marks a lap the queue gave up, and leaves a verdict alone', function (string $before, string $after) {
    $lap = GameLapRecord::factory()->for(User::factory())->create(['verify_status' => $before]);
    $race = GameRaceRecord::factory()->for(User::factory())->create(['verify_status' => $before]);

    (new ValidateGameLapJob($lap->id))->failed(new RuntimeException('killed'));
    (new ValidateGameRaceJob($race->id))->failed(null);

    expect($lap->refresh()->verify_status)->toBe($after)
        ->and($race->refresh()->verify_status)->toBe($after);
})->with([['pending', 'error'], ['verified', 'verified'], ['rejected', 'rejected']]);

it('gives a job that throws two tries, not twelve', function () {
    $this->mock(NodeReplayRunner::class)->shouldReceive('run')->twice()->andThrow(new RuntimeException('no database'));
    $lap = GameLapRecord::factory()->for(User::factory())->create(['track_slug' => 'monza', 'verify_status' => 'pending', 'input_trace' => '{}']);
    ValidateGameLapJob::dispatch($lap->id);

    foreach (range(1, 4) as $_) {
        workOnce();
    }

    expect($lap->refresh()->verify_status)->toBe('error')
        ->and(DB::table('failed_jobs')->count())->toBe(1);
});

// --- The limits --------------------------------------------------------------

it('serves a crowd behind one address and still stops one hammering browser', function () {
    foreach (range(1, 100) as $guest) {
        $this->withHeader('User-Agent', "Phone {$guest}")->getJson('/game/leaderboard/monza')->assertOk();
    }

    $one = $this->withHeader('User-Agent', 'One phone');
    foreach (range(1, 60) as $_) {
        $one->getJson('/game/leaderboard/monza')->assertOk();
    }
    $one->getJson('/game/leaderboard/monza')->assertTooManyRequests();
    $this->withHeader('User-Agent', 'Phone 1')->getJson('/game/leaderboard/monza')->assertOk();
});

it('stops a script that changes its browser name at the limit of the address', function () {
    foreach (range(1, 300) as $i) {
        $this->withHeader('User-Agent', "Phone {$i}")
            ->postJson('/game/visit', ['kind' => GameVisit::KIND_VIEW, 'device' => 'mobile'])->assertNoContent();
    }

    $this->withHeader('User-Agent', 'Phone 301')
        ->postJson('/game/visit', ['kind' => GameVisit::KIND_VIEW, 'device' => 'mobile'])->assertTooManyRequests();
    expect(GameVisit::query()->count())->toBe(300);
});

it('lets nobody fill the replay queue alone, and nobody else waits for it', function () {
    Bus::fake();
    $flooder = User::factory()->create();

    foreach (range(1, 6) as $_) {
        $this->actingAs($flooder)->postJson('/game/lap', openingLapPayload())->assertOk();
    }
    $this->actingAs($flooder)->postJson('/game/lap', openingLapPayload())
        ->assertTooManyRequests()->assertHeader('Retry-After');
    $this->actingAs(User::factory()->create())->postJson('/game/lap', openingLapPayload())->assertOk();

    Bus::assertDispatchedTimes(ValidateGameLapJob::class, 7);
});

it('stops at the hour\'s limit too', function () {
    Bus::fake();
    $this->actingAs(User::factory()->create());

    foreach (range(1, 80) as $i) {
        $this->postJson('/game/lap', openingLapPayload())->assertOk();
        $i % 6 === 0 && $this->travel(61)->seconds();
    }

    $this->travel(61)->seconds();
    $this->postJson('/game/lap', openingLapPayload())->assertTooManyRequests();
});

// --- Pages of the old game ---------------------------------------------------

it('tells a page of the old game that its lap is of the old game', function () {
    $this->actingAs(User::factory()->create());
    $race = ['track' => 'monza', 'race_ms' => 270_000, 'penalties' => 0, 'position' => 2, 'trace' => 'x', 'sim_version' => 3, 'race_version' => 2];

    foreach ([['/game/lap', openingLapPayload(['sim_version' => 3])], ['/game/race', $race]] as [$url, $payload]) {
        $this->postJson($url, $payload)->assertUnprocessable()
            ->assertJsonPath('message', 'Играта е обновена и това време е от старата ѝ версия. Презареди страницата и карай пак.')
            ->assertJsonValidationErrors('sim_version');
    }
});

it('says in words why a lap was not saved', function (int $status, string $words) {
    $this->actingAs($user = User::factory()->create());

    if ($status === 404) {
        config(['features.game' => false]);
    } elseif ($status === 403) {
        $user->update(['banned_at' => now()]);
    } elseif ($status === 401) {
        auth()->logout();
    } elseif ($status === 500) {
        config(['app.debug' => false]);
        $this->mock(LeaderboardService::class)->shouldReceive('record')->andThrow(new RuntimeException('secret'));
    }

    $this->postJson('/game/lap', openingLapPayload())->assertStatus($status)->assertJsonPath('message', $words);
})->with([
    [401, 'Вече не си вписан и времето не се записа. Влез отново и карай пак.'],
    [403, 'Профилът ти е блокиран и времето не се записа.'],
    [404, 'Играта е затворена в момента и времето не се записа. Презареди страницата.'],
    [500, 'При нас нещо се обърка и времето не се записа. Опитай пак след малко.'],
]);

it('has words for an expired page, and leaves other answers alone', function () {
    $words = fn (string $url, int $status): string => GameErrorWords::apply(
        response()->json(['message' => 'CSRF token mismatch.'], $status),
        Request::create($url, 'POST'),
    )->getData()->message;

    expect($words('/game/lap', 419))->toStartWith('Страницата стои отворена твърде дълго')
        ->and($words('/game/race', 429))->toStartWith('Твърде много времена')
        ->and($words('/login', 419))->toBe('CSRF token mismatch.')
        ->and($words('/game/lap', 200))->toBe('CSRF token mismatch.');

    $this->actingAs(User::factory()->create())->postJson('/game/lap', openingLapPayload(['track' => 'nowhere']))
        ->assertJsonValidationErrors('track');
});

it('reads what the old game left in the browser', function () {
    $process = new Process([(string) config('game.validator.node', 'node'), base_path('scripts/game/old-player-selftest.mjs')]);
    $process->setTimeout(60)->run();

    expect($process->isSuccessful())->toBeTrue($process->getErrorOutput())
        ->and($process->getOutput())->toContain('old-player: OK');
});

// --- The board on a busy track -------------------------------------------------

it('offers the ghosts of the shown players only, asked in one query', function () {
    $laps = GameLapRecord::factory()->count(12)->sequence(fn ($s) => ['lap_ms' => 80_000 + $s->index, 'ghost_frames' => $s->index % 2 ? 'x' : null])
        ->create(['track_slug' => 'monza', 'verify_status' => 'verified', 'sim_version' => (int) config('game.sim_version')]);

    $top = app(LeaderboardService::class)->topLaps('monza');

    expect($top)->toHaveCount(10)
        ->and($top->pluck('user_id')->all())->toBe($laps->take(10)->pluck('user_id')->all())
        ->and($top->pluck('has_ghost')->all())->toBe([false, true, false, true, false, true, false, true, false, true]);
});
