<?php

declare(strict_types=1);

use App\Jobs\ValidateGameLapJob;
use App\Jobs\ValidateGameRaceJob;
use App\Models\GameLapRecord;
use App\Models\GameRaceRecord;
use App\Models\User;
use App\Services\Game\LeaderboardService;
use App\Services\Game\NodeReplayRunner;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Queue;

/*
 * Laps and races whose replay failed on our side ('error') count nowhere, and
 * the hourly game:review-sweep has them replayed again (GameReplayRetryService).
 */
beforeEach(function () {
    config(['features.game' => true]);
    $this->freezeSecond();
});

/** @param array<string, mixed> $over */
function unverifiedLap(array $over = []): GameLapRecord
{
    return GameLapRecord::factory()->for(User::factory())->create([
        'track_slug' => 'monza',
        'input_trace' => sprintf('{"v":%d,"start":{"spawn":1367},"inputs":"AQE="}', config('game.sim_version')),
        'verify_status' => 'error',
        ...$over,
    ]);
}

/** @param array<string, mixed> $over */
function unverifiedRace(array $over = []): GameRaceRecord
{
    return GameRaceRecord::factory()->for(User::factory())->create(['track_slug' => 'monza', 'verify_status' => 'error', ...$over]);
}

it('sends the laps and races of the last two weeks whose replay failed to the queue again', function (string $state) {
    Queue::fake();
    config(match ($state) {
        'open' => ['features.game' => true],
        'locked' => ['features.game' => false, 'features.game_opens_at' => '2027-01-11T10:30'],
    });
    $lap = unverifiedLap(['driven_locked' => $state === 'locked']);
    $race = unverifiedRace(['driven_locked' => $state === 'locked']);
    $almostTooOld = unverifiedLap(['created_at' => now()->subDays(14)]);

    // Nothing to replay, or nothing a replay of today could say about them.
    unverifiedLap(['created_at' => now()->subDays(14)->subSecond()]);
    unverifiedLap(['input_trace' => null]);
    unverifiedLap(['sim_version' => 3]);
    unverifiedRace(['race_version' => 2]);
    foreach (['pending', 'verified', 'review', 'rejected'] as $status) {
        unverifiedLap(['verify_status' => $status]);
        unverifiedRace(['verify_status' => $status]);
    }

    $this->artisan('game:review-sweep')
        ->expectsOutput('Пратени за ново преиграване след грешка при нас: 3.')
        ->assertSuccessful();

    Queue::assertPushed(ValidateGameLapJob::class, 2);
    Queue::assertPushed(ValidateGameLapJob::class, fn ($job): bool => $job->recordId === $lap->id);
    Queue::assertPushed(ValidateGameLapJob::class, fn ($job): bool => $job->recordId === $almostTooOld->id);
    Queue::assertPushed(ValidateGameRaceJob::class, 1);
    Queue::assertPushed(ValidateGameRaceJob::class, fn ($job): bool => $job->recordId === $race->id);

    // Only the replay brings them back; waiting for it counts for nothing.
    expect($lap->refresh()->verify_status)->toBe('error')
        ->and($race->refresh()->verify_status)->toBe('error');
})->with(['open', 'locked']);

it('brings an honest lap back to the board once Node works again', function () {
    config(['queue.default' => 'database']);
    $lap = unverifiedLap(['lap_ms' => 101000]);
    $this->mock(NodeReplayRunner::class)->shouldReceive('run')->twice()->andReturn(null, [
        'status' => 'finished', 'lapMs' => 101000, 'sectorsMs' => [30000, 30000, 41000], 'valid' => true, 'lapTicks' => 12120, 'frames' => 'x',
    ]);
    $sweepAndWork = function (): void {
        $this->artisan('game:review-sweep')->assertSuccessful();
        Artisan::call('queue:work', ['connection' => 'database', '--once' => true, '--sleep' => 0]);
    };

    $sweepAndWork();

    expect($lap->refresh()->verify_status)->toBe('error')
        ->and(app(LeaderboardService::class)->topLaps('monza'))->toBeEmpty();

    $this->travel(1)->hours();
    $sweepAndWork();

    expect($lap->refresh()->verify_status)->toBe('verified')
        ->and(app(LeaderboardService::class)->topLaps('monza')->pluck('lap_ms')->all())->toBe([101000])
        ->and(DB::table('jobs')->count())->toBe(0);
});

it('gives a second try to a lap that had waited days for a sleeping worker when its first one failed', function () {
    config(['queue.default' => 'database']);
    $lap = unverifiedLap(['verify_status' => 'pending', 'lap_ms' => 101000]);
    ValidateGameLapJob::dispatch($lap->id);
    $this->mock(NodeReplayRunner::class)->shouldReceive('run')->twice()->andReturn(null, [
        'status' => 'finished', 'lapMs' => 101000, 'sectorsMs' => [30000, 30000, 41000], 'valid' => true, 'lapTicks' => 12120, 'frames' => 'x',
    ]);
    $work = fn () => Artisan::call('queue:work', ['connection' => 'database', '--once' => true, '--sleep' => 0]);

    $this->travel(3)->days();
    $work();
    expect($lap->refresh()->verify_status)->toBe('error');

    $this->travel(1)->hours();
    $this->artisan('game:review-sweep')->assertSuccessful();
    $work();
    expect($lap->refresh()->verify_status)->toBe('verified');
});

it('asks for no second replay while the first one still waits for the worker', function () {
    config(['queue.default' => 'database']);
    unverifiedLap();
    unverifiedRace();

    foreach (range(1, 5) as $_) {
        $this->artisan('game:review-sweep')->assertSuccessful();
        $this->travel(1)->hours();
    }

    expect(DB::table('jobs')->count())->toBe(2);
});

it('takes at most fifty in one run, and the rest in the next', function () {
    Queue::fake();
    $laps = collect(range(1, 40))->map(fn () => unverifiedLap()->id);
    $races = collect(range(1, 20))->map(fn () => unverifiedRace()->id);
    $asked = fn (): int => Queue::pushed(ValidateGameLapJob::class)->count() + Queue::pushed(ValidateGameRaceJob::class)->count();

    $this->travel(10)->minutes();
    $this->artisan('game:review-sweep')
        ->expectsOutput('Пратени за ново преиграване след грешка при нас: 50.')
        ->assertSuccessful();
    expect($asked())->toBe(50);

    // The ten that had no turn go first, whatever became of the others.
    $this->travel(1)->hours();
    $this->artisan('game:review-sweep')->assertSuccessful();

    expect(Queue::pushed(ValidateGameLapJob::class)->pluck('recordId')->unique()->sort()->values()->all())->toBe($laps->all())
        ->and(Queue::pushed(ValidateGameRaceJob::class)->pluck('recordId')->unique()->sort()->values()->all())->toBe($races->all());
});

it('never approves by time what nobody has replayed', function () {
    Queue::fake();
    $lap = unverifiedLap(['flagged_at' => now(), 'review_reason' => 'fast_bot']);
    $race = unverifiedRace();

    foreach ([1, 47, 1, 24] as $hours) {
        $this->travel($hours)->hours();
        $this->artisan('game:review-sweep')->expectsOutput('Няма обиколки с изтекъл срок за преглед.')->assertSuccessful();
    }

    expect($lap->refresh()->verify_status)->toBe('error')
        ->and($race->refresh()->verify_status)->toBe('error')
        ->and($lap->user->badges()->count())->toBe(0);
});

it('only counts them in a dry run', function () {
    Queue::fake();
    unverifiedLap();

    $this->artisan('game:review-sweep', ['--dry-run' => true])
        ->expectsOutput('[dry-run] За ново преиграване след грешка при нас: 1.')
        ->assertSuccessful();

    Queue::assertNothingPushed();
});
