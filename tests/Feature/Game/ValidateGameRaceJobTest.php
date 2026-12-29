<?php

declare(strict_types=1);

use App\Jobs\ValidateGameRaceJob;
use App\Models\GameRaceRecord;
use App\Models\User;
use App\Services\Game\NodeReplayRunner;

/**
 * Истински end-to-end: PHP job → Node валидатор → същата симулация на цялото
 * поле. Фикстурата е реално състезание (автопилот срещу решетката) —
 * регенерира се с scripts/game/make-race-fixture.mjs при промяна на версиите.
 */
beforeEach(function () {
    config(['features.game' => true]);

    $this->fixture = json_decode(
        (string) file_get_contents(base_path('tests/Fixtures/game/race.json')),
        true,
        512,
        JSON_THROW_ON_ERROR,
    );
});

/**
 * @param  array<string, mixed>  $overrides
 */
function fixtureRace(array $fixture, array $overrides = []): GameRaceRecord
{
    return GameRaceRecord::factory()->for(User::factory()->create())->create(array_merge([
        'track_slug' => $fixture['track'],
        'race_ms' => $fixture['race_ms'],
        'penalties' => $fixture['penalties'],
        'total_ms' => $fixture['total_ms'],
        'position' => $fixture['position'],
        'input_trace' => $fixture['trace'],
        'sim_version' => $fixture['sim_version'],
        'race_version' => $fixture['race_version'],
        'verify_status' => 'pending',
    ], $overrides));
}

$withoutNode = fn (): bool => trim((string) shell_exec('node --version 2>&1')) === '';

it('има retry прозорец над максималното време на валидатора', function () {
    $job = new ValidateGameRaceJob(1);

    expect(ValidateGameRaceJob::REPLAY_SECONDS)->toBeLessThan($job->timeout)
        ->and(config('queue.connections.database.retry_after'))->toBeGreaterThan($job->timeout);
});

it('потвърждава истинско състезание чрез преиграване на цялото поле в Node', function () {
    $record = fixtureRace($this->fixture, [
        // Клиентът праща временна позиция; окончателната идва от преиграването.
        'position' => 1,
    ]);

    // По-бавно състезание на същия потребител с дух — чисти се, щом новото
    // стане най-доброто с кадри.
    $older = GameRaceRecord::factory()->for($record->user)->create([
        'track_slug' => $this->fixture['track'],
        'total_ms' => $this->fixture['total_ms'] + 60000,
        'ghost_frames' => 'стари-кадри',
        'race_ticks' => 999,
    ]);

    (new ValidateGameRaceJob($record->id))->handle(new NodeReplayRunner);

    $record->refresh();

    expect($record->verify_status)->toBe('verified')
        ->and($record->verified_total_ms)->toBe($this->fixture['total_ms'])
        ->and($record->total_ms)->toBe($this->fixture['total_ms'])
        ->and($record->position)->toBe($this->fixture['final_position'])
        // Кадрите на духа от гасенето до флага — за задочните битки.
        ->and($record->ghost_frames)->not->toBeNull()
        ->and($record->race_ticks)->toBe($this->fixture['race_ticks'])
        ->and($older->refresh()->ghost_frames)->toBeNull();
})->skip($withoutNode, 'Node не е наличен в тази среда.');

it('пише класа на управлението на състезанието и от истинския валидатор', function () {
    $record = fixtureRace($this->fixture);

    (new ValidateGameRaceJob($record->id))->handle(new NodeReplayRunner);

    // make-race-fixture.mjs drives the autopilot: analog bytes (A8.1). On
    // RACE's mirror 29,029 of today's 33,194 steer bytes are off the ladder.
    expect($record->refresh()->verify_status)->toBe('verified')
        ->and($record->steer_class)->toBe('analog');
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === ''
        || ! str_contains((string) file_get_contents(base_path('scripts/game/validate-race.mjs')), 'steerClass'),
    'Node is missing, or validate-race.mjs has no steerClass yet (RACE lands it at R0).',
);

it('отхвърля състезание с подправено по-бързо време', function () {
    $record = fixtureRace($this->fixture, [
        'race_ms' => $this->fixture['race_ms'] - 30000,
        'total_ms' => $this->fixture['total_ms'] - 30000,
    ]);

    (new ValidateGameRaceJob($record->id))->handle(new NodeReplayRunner);

    $record->refresh();

    // Преиграното време се пази за разследване, но записът е вън от класацията
    // и не оставя дух — фалшиво време не става съперник.
    expect($record->verify_status)->toBe('rejected')
        ->and($record->verified_total_ms)->toBe($this->fixture['total_ms'])
        ->and($record->ghost_frames)->toBeNull();
})->skip($withoutNode, 'Node не е наличен в тази среда.');

it('отхвърля трейс, записан срещу друга решетка', function () {
    $trace = json_decode($this->fixture['trace'], true, 512, JSON_THROW_ON_ERROR);
    $trace['opponents'] = 1;

    $record = fixtureRace($this->fixture, ['input_trace' => json_encode($trace, JSON_THROW_ON_ERROR)]);

    (new ValidateGameRaceJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('rejected');
})->skip($withoutNode, 'Node не е наличен в тази среда.');

it('счупен трейс дава rejected, а не 500', function () {
    $record = fixtureRace($this->fixture, ['input_trace' => 'нещо счупено']);

    (new ValidateGameRaceJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('rejected');
})->skip($withoutNode, 'Node не е наличен в тази среда.');

it('инфраструктурен провал дава error и състезанието не се брои, докато някой не го преиграе', function () {
    config(['game.validator.node' => 'padok-no-such-node-binary']);
    $record = fixtureRace($this->fixture);

    expect(GameRaceRecord::query()->counted()->count())->toBe(1);

    (new ValidateGameRaceJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('error')
        ->and(GameRaceRecord::query()->counted()->count())->toBe(0);

    // The race had been replayed before: a failed second run takes nothing.
    $record->update(['verify_status' => 'verified']);
    (new ValidateGameRaceJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('verified');
});

it('отхвърля чакащ job от стари правила без да стартира валидатора', function () {
    // Несъществуващият node доказва, че валидаторът изобщо не се пуска.
    config(['game.validator.node' => 'padok-no-such-node-binary']);
    $record = fixtureRace($this->fixture, ['race_version' => 0]);

    (new ValidateGameRaceJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('rejected');
});

it('отхвърля истинско състезание, заявено на чужд борд', function () {
    // The fixture is today's race (champion · 3): posting it as a Новак
    // sprint would put a P6, 3-lap total on the P2 sprint board.
    $record = fixtureRace($this->fixture, ['level' => 'novak', 'laps' => 1]);

    (new ValidateGameRaceJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('rejected')
        ->and($record->ghost_frames)->toBeNull();
})->skip($withoutNode, 'Node не е наличен в тази среда.');

it('потвърждава Новак · Спринт от истинския валидатор (фикстурата от R3)', function () {
    $fixture = json_decode(
        (string) file_get_contents(base_path('tests/Fixtures/game/race-novak-sprint.json')),
        true,
        512,
        JSON_THROW_ON_ERROR,
    );
    $record = fixtureRace($fixture, ['level' => 'novak', 'laps' => 1]);

    (new ValidateGameRaceJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('verified')
        ->and($record->total_ms)->toBe($fixture['total_ms'])
        ->and($record->position)->toBe($fixture['final_position'])
        ->and($record->ghost_frames)->not->toBeNull()
        // Whichever driver REGEN chose, the real validator classifies it.
        ->and($record->steer_class)->toBeIn(['digital', 'analog']);
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === ''
        || ! is_file(base_path('tests/Fixtures/game/race-novak-sprint.json')),
    'Node is missing, or REGEN has not written race-novak-sprint.json yet (R3).',
);

/**
 * A NodeReplayRunner that answers with $result and never starts Node.
 *
 * @param  array<string, mixed>|null  $result
 */
function raceReplayReturning(?array $result): NodeReplayRunner
{
    return new class($result) extends NodeReplayRunner
    {
        /** @param array<string, mixed>|null $result */
        public function __construct(private readonly ?array $result) {}

        public function run(string $script, array $payload, int $recordId, int $timeoutSeconds): ?array
        {
            return $this->result;
        }
    };
}

/**
 * validate-race.mjs's answer for a race it reproduced (C2 shape); the board
 * keys are left out when $board is null, as the validator before W3 does.
 *
 * @param  array{0: string, 1: int}|null  $board
 * @param  array<string, mixed>  $extra
 * @return array<string, mixed>
 */
function reproducedRaceResult(GameRaceRecord $record, ?array $board, array $extra = []): array
{
    return [
        'status' => 'finished',
        'raceMs' => $record->race_ms,
        'penalties' => $record->penalties,
        'totalMs' => $record->total_ms,
        'position' => 2,
        'raceTicks' => 40000,
        'frames' => 'кадри-'.$record->id,
        'trailingTicks' => 0,
        ...($board === null ? [] : ['level' => $board[0], 'laps' => $board[1], 'steerClass' => 'digital']),
        ...$extra,
    ];
}

it('приема борда само когато преиграването е карало същия', function (string $level, int $laps, ?array $replayed, string $status) {
    $record = GameRaceRecord::factory()->for(User::factory()->create())->board($level, $laps)->create([
        'track_slug' => 'red_bull_ring',
        'verify_status' => 'pending',
    ]);

    (new ValidateGameRaceJob($record->id))->handle(raceReplayReturning(reproducedRaceResult($record, $replayed)));

    expect($record->refresh()->verify_status)->toBe($status);
})->with([
    'the same board' => ['novak', 1, ['novak', 1], 'verified'],
    'no board in the replay = champion · 3 (validator before W3)' => ['champion', 3, null, 'verified'],
    'a Новак sprint posted as a Шампион race' => ['champion', 3, ['novak', 1], 'rejected'],
    'the right level, the wrong laps' => ['pilot', 3, ['pilot', 1], 'rejected'],
    'a sprint posted with no board in the replay' => ['novak', 1, null, 'rejected'],
]);

it('пази класа на управлението на състезанието, без да го преглежда', function (mixed $steerClass, ?string $stored) {
    $record = GameRaceRecord::factory()->for(User::factory()->create())->create([
        'track_slug' => 'red_bull_ring',
        'verify_status' => 'pending',
    ]);

    (new ValidateGameRaceJob($record->id))->handle(raceReplayReturning(
        reproducedRaceResult($record, ['champion', 3], ['steerClass' => $steerClass])
    ));

    // Races are classified, never reviewed (LB-9): verified whatever the class.
    expect($record->refresh()->verify_status)->toBe('verified')
        ->and($record->steer_class)->toBe($stored);
})->with([
    'digital' => ['digital', 'digital'],
    'analog' => ['analog', 'analog'],
    'unknown' => ['🤖', null],
]);

it('чисти духовете само в борда на новото състезание', function () {
    $user = User::factory()->create();
    // The user's Шампион ghost is faster than anything on the sprint board,
    // and a slower sprint ghost of their own is about to be replaced.
    $champion = GameRaceRecord::factory()->for($user)->create([
        'track_slug' => 'red_bull_ring', 'total_ms' => 250000, 'ghost_frames' => 'шампион', 'race_ticks' => 30000,
    ]);
    $oldSprint = GameRaceRecord::factory()->for($user)->board('novak', 1)->create([
        'track_slug' => 'red_bull_ring', 'race_ms' => 120000, 'penalties' => 0, 'total_ms' => 120000, 'ghost_frames' => 'стар-спринт', 'race_ticks' => 14000,
    ]);
    $sprint = GameRaceRecord::factory()->for($user)->board('novak', 1)->create([
        'track_slug' => 'red_bull_ring', 'race_ms' => 90000, 'penalties' => 0, 'total_ms' => 90000, 'verify_status' => 'pending',
    ]);

    (new ValidateGameRaceJob($sprint->id))->handle(raceReplayReturning(reproducedRaceResult($sprint, ['novak', 1])));

    expect($sprint->refresh()->ghost_frames)->toBe('кадри-'.$sprint->id)
        ->and($oldSprint->refresh()->ghost_frames)->toBeNull()
        ->and($champion->refresh()->ghost_frames)->toBe('шампион');
});
