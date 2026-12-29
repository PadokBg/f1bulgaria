<?php

declare(strict_types=1);

use App\Jobs\ValidateGameLapJob;
use App\Models\GameLapRecord;
use App\Models\User;
use App\Services\Badges\BadgeService;
use App\Services\Game\GameLapReviewService;
use App\Services\Game\LeaderboardService;
use App\Services\Game\NodeReplayRunner;
use Illuminate\Support\Facades\File;

/**
 * Истински end-to-end: PHP job → Node валидатор → същата симулация.
 * Фикстурите са реални обиколки (автопилот от соло спауна), генерирани със
 * sim.js — при промяна на физиката се регенерират с
 * scripts/game/make-fixture.mjs.
 *
 * The anti-cheat review cases (W3.8) fake the replay instead: an honest
 * trace cannot beat the fastest bot by a second, which is the point of the
 * rule. They run against a scratch public/ with an official ghost of their
 * own, because the real ghosts are regenerated (REGEN, R2).
 */
beforeEach(function () {
    config(['features.game' => true]);
    $this->scratchDirs = [];

    $this->fixture = json_decode(
        (string) file_get_contents(base_path('tests/Fixtures/game/monza-lap.json')),
        true,
        512,
        JSON_THROW_ON_ERROR,
    );
});

afterEach(function () {
    foreach ($this->scratchDirs as $dir) {
        File::deleteDirectory($dir);
    }
});

it('има retry прозорец над максималното време на валидатора', function () {
    $job = new ValidateGameLapJob(1);

    // Node is stopped first, then the job; the queue hands it out again last.
    expect(ValidateGameLapJob::REPLAY_SECONDS)->toBeLessThan($job->timeout)
        ->and(config('queue.connections.database.retry_after'))->toBeGreaterThan($job->timeout);
});

it('потвърждава истинска обиколка чрез преиграване в Node', function () {
    $record = GameLapRecord::factory()->for(User::factory()->create())->create([
        'track_slug' => 'monza',
        'lap_ms' => $this->fixture['lap_ms'],
        'sector1_ms' => $this->fixture['sectors_ms'][0],
        'sector2_ms' => $this->fixture['sectors_ms'][1],
        'sector3_ms' => $this->fixture['sectors_ms'][2],
        'input_trace' => $this->fixture['trace'],
        'sim_version' => $this->fixture['sim_version'],
        'verify_status' => 'pending',
    ]);

    // По-стара (по-бавна) обиколка на същия потребител с кадри — pruning-ът
    // трябва да ги изчисти, щом новата стане най-добрата с дух.
    $older = GameLapRecord::factory()->for($record->user)->create([
        'track_slug' => 'monza',
        'lap_ms' => $this->fixture['lap_ms'] + 60000,
        'verify_status' => 'verified',
        'ghost_frames' => 'старите-кадри',
        'lap_ticks' => 999,
    ]);

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    $record->refresh();

    expect($record->verify_status)->toBe('verified')
        ->and($record->verified_lap_ms)->toBe($this->fixture['lap_ms'])
        // Преиграното време е авторитетното — записът го носи.
        ->and($record->lap_ms)->toBe($this->fixture['lap_ms'])
        // Кадрите на духа идват от преиграването — дуелите ги чакат.
        ->and($record->ghost_frames)->not->toBeNull()
        ->and($record->lap_ticks)->toBeGreaterThan(0)
        // Само най-добрата обиколка пази кадри.
        ->and($older->refresh()->ghost_frames)->toBeNull();
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === '',
    'Node не е наличен в тази среда.',
);

/**
 * A pending record for one of the fixtures in tests/Fixtures/game, on the
 * track the test says it was driven on. The test names it because a trace
 * replayed on the wrong track fails as "verified_lap_ms ≠ claimed", which at
 * R5 would read like a sim regression; today's fixtures carry no track, and
 * from R3 on make-fixture.mjs writes it into every fixture (LB-A16), which
 * must then agree.
 */
function pendingFixtureLap(string $file, string $trackSlug = 'monza'): GameLapRecord
{
    $fixture = json_decode(
        (string) file_get_contents(base_path("tests/Fixtures/game/{$file}")),
        true,
        512,
        JSON_THROW_ON_ERROR,
    );

    expect($fixture['track'] ?? $trackSlug)->toBe($trackSlug, "{$file} names another track than the test.");

    return GameLapRecord::factory()->for(User::factory()->create())->create([
        'track_slug' => $trackSlug,
        'lap_ms' => $fixture['lap_ms'],
        'sector1_ms' => $fixture['sectors_ms'][0],
        'sector2_ms' => $fixture['sectors_ms'][1],
        'sector3_ms' => $fixture['sectors_ms'][2],
        'input_trace' => $fixture['trace'],
        'sim_version' => $fixture['sim_version'],
        'verify_status' => 'pending',
    ]);
}

it('потвърждава обиколка с простени излизания отвъд лимита (SIM v4)', function () {
    // A novice who runs past the track-limit margin without gaining time.
    // SIM v3 invalidated any 0.4 s off the asphalt, so this lap was lost;
    // make-fixture.mjs asserts both facts before it writes the fixture.
    $record = pendingFixtureLap('monza-lap-wide.json');

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    $record->refresh();

    expect($record->verify_status)->toBe('verified')
        ->and($record->verified_lap_ms)->toBe($record->lap_ms)
        ->and($record->ghost_frames)->not->toBeNull();
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === '',
    'Node не е наличен в тази среда.',
);

/**
 * The fixtures manifest make-fixture.mjs writes at R3 (LB-A16,
 * tests/Fixtures/game/manifest.json): one row per fixture with its case,
 * file, track, the verdict the final rules give it, the validator's reason,
 * EP and the lap delta against the same driver's clean lap. The cases whose
 * file and track only make-fixture's search knows read their row here, so
 * R3 changes nothing in this file. null while the manifest has no such row
 * or its fixture does not exist.
 *
 * @return array{case: string, file: string, track: string, verdict: string, reason: string|null, ep_ms: int|null, lap_delta_ms: int|null}|null
 */
function fixtureCase(string $case): ?array
{
    $path = base_path('tests/Fixtures/game/manifest.json');

    if (! is_file($path)) {
        return null;
    }

    $manifest = json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);

    foreach ((array) ($manifest['fixtures'] ?? []) as $row) {
        if (! is_array($row) || ($row['case'] ?? null) !== $case) {
            continue;
        }

        $file = (string) ($row['file'] ?? '');

        return $file !== '' && basename($file) === $file && is_string($row['track'] ?? null)
            && is_file(base_path("tests/Fixtures/game/{$file}")) ? $row : null;
    }

    return null;
}

/**
 * A case that has a fixture today: the manifest's row once R3 wrote the
 * manifest, else today's file on its track.
 *
 * @return array{file: string, track: string}|null
 */
function fixtureCaseOrToday(string $case, string $file, string $track): ?array
{
    if (is_file(base_path('tests/Fixtures/game/manifest.json'))) {
        return fixtureCase($case);
    }

    return is_file(base_path("tests/Fixtures/game/{$file}")) ? ['file' => $file, 'track' => $track] : null;
}

it('отхвърля обиколка със срязан завой и не пази дух', function () {
    // The manifest's 'cut' row (a flat chord, at Monza today): it pays by
    // LB-A16's first branch (EP of at least 0.2 s; 240 ms in R3's manifest)
    // and is still slower over the whole lap (+5.1 s). So the rejection rests
    // on the cut rule, not on a faster time: the replay finishes the lap but
    // marks it invalid (reason 'cut'), and it never reaches the board or the
    // duels.
    $case = fixtureCaseOrToday('cut', 'monza-lap-cut.json', 'monza');
    $record = pendingFixtureLap($case['file'], $case['track']);
    $claimedMs = $record->lap_ms;

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    $record->refresh();

    expect($record->verify_status)->toBe('rejected')
        ->and($record->verified_lap_ms)->toBe($claimedMs)
        ->and($record->ghost_frames)->toBeNull()
        ->and($record->lap_ticks)->toBeNull();
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === ''
        || fixtureCaseOrToday('cut', 'monza-lap-cut.json', 'monza') === null,
    'Node is missing, or the manifest (R3) has no "cut" row with its fixture.',
);

it('отхвърля летящ старт от самия спаун (обратен завой преди линията)', function () {
    // No reverse gear, but two tight U-turns on the asphalt give a run-up
    // from behind the spawn: faster at the line, all from {spawn}, so the
    // validator replays it exactly. SIM v4 marks such a lap invalid
    // ('runup', sim.js SOLO_RUNUP); make-fixture.mjs asserts it is faster
    // than the clean spawn lap before it writes the fixture.
    $record = pendingFixtureLap('monza-lap-uturn.json');
    $claimedMs = $record->lap_ms;

    expect($claimedMs)->toBeLessThan($this->fixture['lap_ms']);

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    $record->refresh();

    expect($record->verify_status)->toBe('rejected')
        ->and($record->verified_lap_ms)->toBe($claimedMs)
        ->and($record->ghost_frames)->toBeNull()
        ->and($record->lap_ticks)->toBeNull();
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === '',
    'Node не е наличен в тази среда.',
);

it('отхвърля обиколка без соло спауна, дори валидна и по-бърза', function (string $file, ?callable $forgeStart) {
    // Since SIM v4 the server replays every solo lap from the spawn it
    // computes itself. A client that skips the spawn for a full out-lap
    // reaches the line faster (0.2–0.7 s a lap); a trace naming another spawn
    // is forged. Neither may reach the board or leave a ghost.
    $record = pendingFixtureLap($file);

    if ($forgeStart !== null) {
        $trace = json_decode($record->input_trace, true, 512, JSON_THROW_ON_ERROR);
        $trace['start'] = $forgeStart($trace['start']);
        $record->update(['input_trace' => json_encode($trace, JSON_THROW_ON_ERROR)]);
    }

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    $record->refresh();

    expect($record->verify_status)->toBe('rejected')
        ->and($record->verified_lap_ms)->toBeNull()
        ->and($record->ghost_frames)->toBeNull()
        ->and($record->lap_ticks)->toBeNull();
})->with([
    'rolling start after a full out-lap' => ['monza-lap-rolling.json', null],
    'another spawn index' => ['monza-lap.json', fn (array $start): array => ['spawn' => $start['spawn'] - 50]],
    'no spawn at all' => ['monza-lap.json', fn (array $start): array => []],
])->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === '',
    'Node не е наличен в тази среда.',
);

it('отхвърля обиколка с подправено (по-бързо) време', function () {
    // Твърди 30 секунди по-бързо от каквото трейсът реално вози.
    $claimedMs = $this->fixture['lap_ms'] - 30000;
    // The forged sectors still add up to the claimed time and stay at zero or
    // above: the columns are unsigned, and MySQL in strict mode refuses a
    // negative sector before the replay could ever see it.
    $sectorMs = intdiv($claimedMs, 3);
    $sectors = [$sectorMs, $sectorMs, $claimedMs - 2 * $sectorMs];

    expect(array_sum($sectors))->toBe($claimedMs)
        ->and(min($sectors))->toBeGreaterThanOrEqual(0);

    $record = GameLapRecord::factory()->for(User::factory()->create())->create([
        'track_slug' => 'monza',
        'lap_ms' => $claimedMs,
        'sector1_ms' => $sectors[0],
        'sector2_ms' => $sectors[1],
        'sector3_ms' => $sectors[2],
        'input_trace' => $this->fixture['trace'],
        'sim_version' => $this->fixture['sim_version'],
        'verify_status' => 'pending',
    ]);

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    $record->refresh();

    // Отхвърлена обиколка никога не оставя дух — иначе фалшиво време би
    // се раздавало като съперник за дуели.
    expect($record->verify_status)->toBe('rejected')
        ->and($record->ghost_frames)->toBeNull();
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === '',
    'Node не е наличен в тази среда.',
);

it('счупен трейс дава rejected, а не 500', function () {
    $record = GameLapRecord::factory()->for(User::factory()->create())->create([
        'track_slug' => 'monza',
        'lap_ms' => 90000,
        'input_trace' => 'нещо счупено',
        'sim_version' => (int) config('game.sim_version'),
        'verify_status' => 'pending',
    ]);

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('rejected');
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === '',
    'Node не е наличен в тази среда.',
);

/*
 * Each of these is refused before the replay. A trace that could hold the
 * worker would run into REPLAY_SECONDS and end as 'error', not 'rejected'.
 */
it('отхвърля веднага трейс, който не може да е от играта', function (Closure $inputs) {
    $record = GameLapRecord::factory()->for(User::factory()->create())->create([
        'track_slug' => 'monza',
        'lap_ms' => 63000,
        'input_trace' => json_encode(['v' => 4, 'start' => ['spawn' => 1367], 'inputs' => $inputs()]),
        'sim_version' => 4,
        'verify_status' => 'pending',
    ]);

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('rejected')
        ->and($record->steer_class)->toBeNull();
})->with([
    // 60 bytes from anybody held the only worker for 90 s and stayed first.
    'an object that claims a length' => [fn (): array => ['length' => 150_000_000]],
    'a list of numbers' => [fn (): array => [128, 1, 128, 1]],
    'a serialized buffer' => [fn (): array => ['type' => 'Buffer', 'data' => [128, 1]]],
    'no inputs' => [fn (): string => ''],
    // The game drops a recording over 150 000 ticks; the request lets 620 000 signs in.
    'text longer than any run' => [fn (): string => base64_encode(str_repeat("\x80\x01", 200_001))],
])->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === '',
    'Node не е наличен в тази среда.',
);

it('отхвърля чакащ job от стара симулация без да стартира валидатора', function () {
    $record = GameLapRecord::factory()->for(User::factory()->create())->create([
        'track_slug' => 'monza',
        'lap_ms' => 90000,
        'input_trace' => '{"v":2,"start":{},"inputs":"AAA="}',
        'sim_version' => 2,
        'verify_status' => 'pending',
    ]);

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('rejected');
});

/**
 * A NodeReplayRunner that answers with $result and never starts Node.
 *
 * @param  array<string, mixed>|null  $result
 */
function lapReplayReturning(?array $result): NodeReplayRunner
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
 * validate-lap.mjs's answer for a lap it reproduced (C2 shape).
 *
 * @param  array<string, mixed>  $extra
 * @return array<string, mixed>
 */
function reproducedLapResult(int $lapMs, array $extra = []): array
{
    return [
        'status' => 'finished',
        'lapMs' => $lapMs,
        'sectorsMs' => [30000, 30000, $lapMs - 60000],
        'valid' => true,
        'lapTicks' => intdiv($lapMs * 120, 1000),
        'frames' => 'кадри-'.$lapMs,
        'steerClass' => 'analog',
        ...$extra,
    ];
}

/**
 * A scratch public/ for the review cases: Monza's track file (the job only
 * checks that it exists) and, unless null, an official ghost of our own.
 *
 * @param  array<string, mixed>|null  $ghost
 */
function reviewPublicDir(object $test, ?array $ghost): void
{
    $dir = sys_get_temp_dir().DIRECTORY_SEPARATOR.'padok-lap-review-'.bin2hex(random_bytes(6));
    $test->scratchDirs[] = $dir;

    File::ensureDirectoryExists($dir.'/game-tracks');
    File::put($dir.'/game-tracks/monza.json', '{}');

    if ($ghost !== null) {
        File::ensureDirectoryExists($dir.'/game-ghosts');
        File::put($dir.'/game-ghosts/monza.json', json_encode($ghost, JSON_THROW_ON_ERROR));
    }

    app()->usePublicPath($dir);
}

/**
 * The official Monza ghost of the review cases: Сребро 2:00, the fastest bot 1:40.
 *
 * @param  array<string, mixed>  $overrides
 * @return array<string, mixed>
 */
function reviewGhost(array $overrides = []): array
{
    return [
        'v' => (int) config('game.sim_version'),
        'lapMs' => 120000,
        'lapTicks' => 14400,
        'sectorsMs' => [40000, 40000, 40000],
        'frames' => '',
        'fastBotMs' => 100000,
        ...$overrides,
    ];
}

/** A pending Monza lap whose (faked) replay reproduces $lapMs exactly. */
function pendingReviewLap(int $lapMs, ?User $user = null): GameLapRecord
{
    return GameLapRecord::factory()->for($user ?? User::factory()->create())->create([
        'track_slug' => 'monza',
        'lap_ms' => $lapMs,
        'sector1_ms' => 30000,
        'sector2_ms' => 30000,
        'sector3_ms' => $lapMs - 60000,
        'input_trace' => sprintf('{"v":%d,"start":{"spawn":1367},"inputs":"AQE="}', config('game.sim_version')),
        'sim_version' => (int) config('game.sim_version'),
        'verify_status' => 'pending',
    ]);
}

it('праща в преглед обиколка, по-бърза от най-бързия бот с над секунда, и тя се брои веднага', function (int $lapMs, string $status) {
    reviewPublicDir($this, reviewGhost());
    $record = pendingReviewLap($lapMs);

    (new ValidateGameLapJob($record->id))->handle(lapReplayReturning(reproducedLapResult($lapMs)));

    $record->refresh();

    expect($record->verify_status)->toBe($status)
        ->and($record->verified_lap_ms)->toBe($lapMs)
        ->and($record->review_reason)->toBe($status === 'review' ? 'fast_bot' : null)
        ->and($record->flagged_at !== null)->toBe($status === 'review')
        ->and($record->reviewed_at)->toBeNull()
        // A lap in review keeps its ghost and counts on the board at once.
        ->and($record->ghost_frames)->toBe('кадри-'.$lapMs)
        ->and(GameLapRecord::query()->counted()->whereKey($record->id)->exists())->toBeTrue()
        // Badges wait for the approval: none at all for a lap in review.
        ->and($record->user->badges()->count())->toBe($status === 'review' ? 0 : 3);
})->with([
    'more than 1 s under fastBotMs' => [98999, 'review'],
    'exactly 1 s under fastBotMs' => [99000, 'verified'],
]);

it('не праща в преглед по бота без fastBotMs от същата симулация', function (?array $ghost) {
    reviewPublicDir($this, $ghost);
    $record = pendingReviewLap(80000);

    (new ValidateGameLapJob($record->id))->handle(lapReplayReturning(reproducedLapResult(80000)));

    expect($record->refresh()->verify_status)->toBe('verified')
        ->and($record->review_reason)->toBeNull();
})->with([
    // Today's ghosts: REGEN adds fastBotMs at R2. Closures: config() is not
    // there yet when Pest reads the datasets.
    'a ghost without fastBotMs' => [fn (): array => reviewGhost(['fastBotMs' => null])],
    'a ghost from another simulation' => [fn (): array => reviewGhost(['v' => 3])],
    'no ghost file' => [null],
]);

it('праща в преглед първо място с над 2 s преднина пред другите', function (int $lapMs, string $status) {
    reviewPublicDir($this, reviewGhost(['fastBotMs' => null]));
    $rival = User::factory()->create();
    GameLapRecord::factory()->for($rival)->verified()->create(['track_slug' => 'monza', 'lap_ms' => 100000]);
    GameLapRecord::factory()->for($rival)->verified()->create(['track_slug' => 'monza', 'lap_ms' => 104000]);
    // A rejected lap and another track are not the board.
    GameLapRecord::factory()->create(['track_slug' => 'monza', 'lap_ms' => 99000, 'verify_status' => 'rejected']);
    GameLapRecord::factory()->verified()->create(['track_slug' => 'spa', 'lap_ms' => 99000]);

    $record = pendingReviewLap($lapMs);

    (new ValidateGameLapJob($record->id))->handle(lapReplayReturning(reproducedLapResult($lapMs)));

    expect($record->refresh()->verify_status)->toBe($status)
        ->and($record->review_reason)->toBe($status === 'review' ? 'p1_margin' : null);
})->with([
    'P1 by 2.001 s' => [97999, 'review'],
    'P1 by exactly 2 s' => [98000, 'verified'],
    'P2' => [101000, 'verified'],
]);

it('гледа преднината само при обиколка под Злато на официалния дух', function (int $lapMs, string $status, ?Closure $ghost = null) {
    reviewPublicDir($this, $ghost !== null ? $ghost() : reviewGhost(['fastBotMs' => 80000, 'tiers' => ['gold' => ['lapMs' => 95000]]]));
    // A young board: one slow time, which any good driver beats by seconds.
    GameLapRecord::factory()->verified()->create(['track_slug' => 'monza', 'lap_ms' => 130000]);

    $record = pendingReviewLap($lapMs);

    (new ValidateGameLapJob($record->id))->handle(lapReplayReturning(reproducedLapResult($lapMs)));

    expect($record->refresh()->verify_status)->toBe($status)
        ->and($record->review_reason)->toBe($status === 'review' ? 'p1_margin' : null)
        ->and($record->user->badges()->exists())->toBe($status === 'verified');
})->with([
    'slower than gold' => [101000, 'verified'],
    'exactly gold' => [95000, 'verified'],
    'faster than gold' => [94999, 'review'],
    // Nothing to measure with: the rule looks at every lap, as before.
    'a ghost without targets' => [101000, 'review', fn (): array => reviewGhost(['fastBotMs' => null])],
    'targets without gold' => [101000, 'review', fn (): array => reviewGhost(['tiers' => ['silver' => ['lapMs' => 98000]]])],
    'a ghost from another simulation' => [101000, 'review', fn (): array => reviewGhost(['v' => 3, 'tiers' => ['gold' => ['lapMs' => 95000]]])],
]);

it('не праща в преглед на празна класация, нито заради собствените обиколки', function () {
    reviewPublicDir($this, reviewGhost(['fastBotMs' => null]));
    $user = User::factory()->create();
    // The user's own slower lap is not a rival: nobody outpaces themselves into review.
    GameLapRecord::factory()->for($user)->verified()->create(['track_slug' => 'monza', 'lap_ms' => 130000]);

    $record = pendingReviewLap(90000, $user);

    (new ValidateGameLapJob($record->id))->handle(lapReplayReturning(reproducedLapResult(90000)));

    expect($record->refresh()->verify_status)->toBe('verified')
        ->and($user->badges()->pluck('slug')->all())->toContain('game-first-lap', 'game-beat-official', 'game-track-record');
});

it('взима праговете на прегледа от config', function () {
    config(['game.review.fast_bot_margin_ms' => 0, 'game.review.p1_margin_ms' => 500]);
    reviewPublicDir($this, reviewGhost());

    // 1 ms under fastBotMs with no margin: also P1 by far, and fast_bot wins.
    $bot = pendingReviewLap(99999);
    (new ValidateGameLapJob($bot->id))->handle(lapReplayReturning(reproducedLapResult(99999)));

    expect($bot->refresh()->review_reason)->toBe('fast_bot');

    // The board without the bot lap: one rival at 101000.
    GameLapRecord::query()->whereKey($bot->id)->update(['verify_status' => 'rejected']);
    GameLapRecord::factory()->verified()->create(['track_slug' => 'monza', 'lap_ms' => 101000]);

    $near = pendingReviewLap(100600);
    (new ValidateGameLapJob($near->id))->handle(lapReplayReturning(reproducedLapResult(100600)));

    $far = pendingReviewLap(100000);
    (new ValidateGameLapJob($far->id))->handle(lapReplayReturning(reproducedLapResult(100000)));

    expect($near->refresh()->review_reason)->toBeNull()
        ->and($far->refresh()->review_reason)->toBe('p1_margin');
});

it('дава рекорда на пистата на обиколката, която отхвърлената е държала зад себе си', function () {
    reviewPublicDir($this, reviewGhost(['fastBotMs' => null]));
    $honest = User::factory()->create();
    $honestLap = GameLapRecord::factory()->for($honest)->verified()->create(['track_slug' => 'monza', 'lap_ms' => 105000]);
    // Driven after the honest lap but replayed later (the worker was behind):
    // while it was pending it held the record on the board.
    $forged = pendingReviewLap(101000);

    app(BadgeService::class)->evaluateForGameLap($honestLap);

    expect($honest->badges()->pluck('slug')->all())->toContain('game-first-lap')->not->toContain('game-track-record');

    (new ValidateGameLapJob($forged->id))->handle(lapReplayReturning(reproducedLapResult(101000, ['valid' => false])));

    expect($forged->refresh()->verify_status)->toBe('rejected')
        ->and($honest->badges()->pluck('slug')->all())->toContain('game-track-record')
        ->and($forged->user->badges()->count())->toBe(0);
});

it('маха от класацията обиколка, която не успяхме да преиграем, и рекордът минава нататък', function () {
    reviewPublicDir($this, reviewGhost(['fastBotMs' => null]));
    $honest = User::factory()->create();
    $honestLap = GameLapRecord::factory()->for($honest)->verified()->create(['track_slug' => 'monza', 'lap_ms' => 105000]);
    $waiting = pendingReviewLap(101000);

    app(BadgeService::class)->evaluateForGameLap($honestLap);

    expect(app(LeaderboardService::class)->bests('monza')['lap_ms'])->toBe(101000)
        ->and($honest->badges()->pluck('slug')->all())->not->toContain('game-track-record');

    (new ValidateGameLapJob($waiting->id))->handle(lapReplayReturning(null));

    expect($waiting->refresh()->verify_status)->toBe('error')
        ->and(app(LeaderboardService::class)->bests('monza')['lap_ms'])->toBe(105000)
        ->and(app(LeaderboardService::class)->topLaps('monza')->pluck('user_id')->all())->toBe([$honest->id])
        ->and($honest->badges()->pluck('slug')->all())->toContain('game-track-record');
});

it('не взима вече дадена присъда, когато второ преиграване се провали', function (string $verdict) {
    reviewPublicDir($this, reviewGhost());
    $record = pendingReviewLap(101000);
    $record->update(['verify_status' => $verdict]);

    (new ValidateGameLapJob($record->id))->handle(lapReplayReturning(null));

    expect($record->refresh()->verify_status)->toBe($verdict);
})->with(['verified', 'review', 'rejected']);

it('пази часа на маркиране, когато обиколка в преглед се валидира наново (LB-A33)', function () {
    reviewPublicDir($this, reviewGhost());
    $record = pendingReviewLap(98000);

    (new ValidateGameLapJob($record->id))->handle(lapReplayReturning(reproducedLapResult(98000)));
    $flaggedAt = $record->refresh()->flagged_at;

    expect($record->verify_status)->toBe('review')
        ->and($flaggedAt)->not->toBeNull();

    // The job dispatched again by hand a day later: still in review, and the
    // 48 h until game:review-sweep still count from the first flag.
    $this->travel(1)->days();
    (new ValidateGameLapJob($record->id))->handle(lapReplayReturning(reproducedLapResult(98000)));

    $record->refresh();

    expect($record->verify_status)->toBe('review')
        ->and($record->flagged_at->equalTo($flaggedAt))->toBeTrue()
        ->and($record->autoApprovesAt()?->equalTo($flaggedAt->copy()->addHours(48)))->toBeTrue();
});

it('пази предишния дух на играча, докато по-бързата му обиколка е в преглед (LB-A39)', function (string $decision, bool $previousGhostStays) {
    reviewPublicDir($this, reviewGhost());
    $player = User::factory()->create();
    $previous = GameLapRecord::factory()->for($player)->verified()->create([
        'track_slug' => 'monza', 'lap_ms' => 104000, 'ghost_frames' => 'старите-кадри', 'lap_ticks' => 12480,
    ]);
    $flagged = pendingReviewLap(98000, $player);

    (new ValidateGameLapJob($flagged->id))->handle(lapReplayReturning(reproducedLapResult(98000)));

    // In review: both ghosts stay, and the duel serves the faster one, as the board ranks it.
    expect($flagged->refresh()->verify_status)->toBe('review')
        ->and($flagged->ghost_frames)->toBe('кадри-98000')
        ->and($previous->refresh()->ghost_frames)->toBe('старите-кадри')
        ->and(app(LeaderboardService::class)->ghostOf($player->id, 'monza')?->id)->toBe($flagged->id);

    // A slower lap verified meanwhile prunes only itself.
    $slower = pendingReviewLap(110000, $player);
    (new ValidateGameLapJob($slower->id))->handle(lapReplayReturning(reproducedLapResult(110000)));

    expect($slower->refresh()->verify_status)->toBe('verified')
        ->and($slower->ghost_frames)->toBeNull()
        ->and($previous->refresh()->ghost_frames)->toBe('старите-кадри');

    expect(app(GameLapReviewService::class)->{$decision}($flagged))->toBeTrue();

    // Rejected (by mistake or not): the previous ghost is the player's again.
    // Approved: it is verified now, and only the best lap keeps its frames.
    expect($previous->refresh()->ghost_frames)->toBe($previousGhostStays ? 'старите-кадри' : null)
        ->and(app(LeaderboardService::class)->ghostOf($player->id, 'monza')?->id)->toBe($previousGhostStays ? $previous->id : $flagged->id);
})->with([
    '„Отхвърли“' => ['reject', true],
    '„Одобри“' => ['approve', false],
]);

it('пази класа на управлението от преиграването при всеки изход', function (mixed $steerClass, ?string $stored, bool $valid) {
    reviewPublicDir($this, reviewGhost(['fastBotMs' => null]));
    $record = pendingReviewLap(110000);

    (new ValidateGameLapJob($record->id))->handle(lapReplayReturning(
        reproducedLapResult(110000, ['steerClass' => $steerClass, 'valid' => $valid])
    ));

    expect($record->refresh()->steer_class)->toBe($stored)
        ->and($record->verify_status)->toBe($valid ? 'verified' : 'rejected');
})->with([
    'digital (keys, phone buttons)' => ['digital', 'digital', true],
    'analog (gamepad, tilt)' => ['analog', 'analog', true],
    'an unknown value' => ['turbo', null, true],
    'no steerClass (validator before W3)' => [null, null, true],
    'a rejected lap keeps it too' => ['digital', 'digital', false],
]);

it('пише класа на управлението и от истинския валидатор', function () {
    $record = pendingFixtureLap('monza-lap.json');

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    // The autopilot steers with analog bytes (plan §6.3).
    expect($record->refresh()->verify_status)->toBe('verified')
        ->and($record->steer_class)->toBe('analog');
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === ''
        || ! str_contains((string) file_get_contents(base_path('scripts/game/validate-lap.mjs')), 'steerClass'),
    'Node is missing, or validate-lap.mjs has no steerClass yet (SIM lands it at R0).',
);

it('потвърждава дигитално каране от истинския валидатор (фикстурата от R3)', function () {
    $record = pendingFixtureLap('monza-lap-digital.json');

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('verified')
        ->and($record->steer_class)->toBe('digital');
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === ''
        || ! is_file(base_path('tests/Fixtures/game/monza-lap-digital.json')),
    'Node is missing, or REGEN has not written monza-lap-digital.json yet (R3).',
);

it('приема хорда през T3 на Ред Бул Ринг, която не печели време', function () {
    // LB-A16: on the W3 line the T3 chord (off by more than 0.9 m) gains
    // nothing, so it is a valid lap; rbr-lap-t3-cut.json is withdrawn.
    $case = fixtureCase('t3-chord');

    expect($case['track'])->toBe('red_bull_ring')
        ->and($case['verdict'])->toBe('verified');

    $record = pendingFixtureLap($case['file'], 'red_bull_ring');
    $claimedMs = $record->lap_ms;

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('verified')
        ->and($record->verified_lap_ms)->toBe($claimedMs)
        ->and($record->ghost_frames)->not->toBeNull();
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === '' || fixtureCase('t3-chord') === null,
    'Node is missing, or REGEN has not written rbr-lap-t3-chord.json and its manifest row yet (R3).',
);

it('отхвърля пряк път през вътрешността на завой (Маями)', function () {
    // LB-A16: Miami 3256 m (20/15, plan, 0.75), or the search's first case.
    $case = fixtureCase('inside-cut');

    // A fixture named "cut" must pay: EP ≥ 0.2 s, or ≥ 0.3 s off the same driver's clean lap.
    expect($case['verdict'])->toBe('rejected')
        ->and((int) ($case['ep_ms'] ?? 0) >= 200 || (int) ($case['lap_delta_ms'] ?? 0) <= -300)->toBeTrue();

    $record = pendingFixtureLap($case['file'], $case['track']);
    $claimedMs = $record->lap_ms;

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('rejected')
        ->and($record->verified_lap_ms)->toBe($claimedMs)
        ->and($record->ghost_frames)->toBeNull();
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === '' || fixtureCase('inside-cut') === null,
    'Node is missing, or REGEN has not written the inside-cut fixture and its manifest row yet (R3).',
);

it('отхвърля завой, взет на пълна газ през тревата', function () {
    // LB-A16: the first paying flat chord (throttle 1, brake 0) the final rules reject.
    $case = fixtureCase('flat-cut');

    expect($case['verdict'])->toBe('rejected')
        ->and((int) ($case['ep_ms'] ?? 0) >= 200 || (int) ($case['lap_delta_ms'] ?? 0) <= -300)->toBeTrue();

    $record = pendingFixtureLap($case['file'], $case['track']);
    $claimedMs = $record->lap_ms;

    (new ValidateGameLapJob($record->id))->handle(new NodeReplayRunner);

    expect($record->refresh()->verify_status)->toBe('rejected')
        ->and($record->verified_lap_ms)->toBe($claimedMs)
        ->and($record->ghost_frames)->toBeNull();
})->skip(
    fn (): bool => trim((string) shell_exec('node --version 2>&1')) === '' || fixtureCase('flat-cut') === null,
    'Node is missing, or REGEN has not written the flat-cut fixture and its manifest row yet (R3).',
);
