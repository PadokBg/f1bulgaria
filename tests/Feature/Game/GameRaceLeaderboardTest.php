<?php

declare(strict_types=1);

use App\Jobs\ValidateGameRaceJob;
use App\Mail\WeeklyDigestMail;
use App\Models\GameLapRecord;
use App\Models\GameRaceRecord;
use App\Models\Race;
use App\Models\Season;
use App\Models\User;
use App\Services\Game\RaceLeaderboardService;
use App\Services\Newsletter\GameMailBlocks;
use Illuminate\Support\Facades\Queue;

beforeEach(function () {
    config(['features.game' => true]);

    // На sync опашката job-ът би тръгнал инлайн и би викал node срещу
    // фиктивните трейсове — e2e валидацията е в ValidateGameRaceJobTest.
    Queue::fake();
});

/**
 * @return array<string, mixed>
 */
function racePayload(array $overrides = []): array
{
    return array_merge([
        'track' => 'monza',
        'race_ms' => 360000,
        'penalties' => 2,
        'position' => 3,
        'trace' => sprintf(
            '{"v":%d,"rv":%d,"opponents":5,"inputs":"AAAA"}',
            config('game.sim_version'),
            config('game.race_version'),
        ),
        'sim_version' => (int) config('game.sim_version'),
        'race_version' => (int) config('game.race_version'),
    ], $overrides);
}

it('пази правилата на състезанието еднакви в браузъра и на сървъра', function (string $constant, string $configKey) {
    $source = (string) file_get_contents(resource_path('js/game/race.js'));
    preg_match('/export const '.$constant.'\s*=\s*(\d+)\s*;/', $source, $matches);

    expect($matches[1] ?? null)->not->toBeNull()
        ->and((int) $matches[1])->toBe((int) config($configKey));
})->with([
    ['RACE_VERSION', 'game.race_version'],
    ['RACE_OPPONENTS', 'game.race.opponents'],
    ['RACE_TOTAL_LAPS', 'game.race.total_laps'],
    ['RACE_PENALTY_MS', 'game.race.penalty_ms'],
]);

it('страницата показва същите правила, които race.js прилага', function () {
    $page = (string) file_get_contents(resource_path('js/Pages/Game/Index.vue'));

    preg_match('/const RIVAL_COUNT\s*=\s*(\d+);/', $page, $rivals);
    preg_match('/const RACE_TOTAL_LAPS_FALLBACK\s*=\s*(\d+);/', $page, $laps);
    preg_match('/const RACE_PENALTY_SECONDS\s*=\s*(\d+);/', $page, $penalty);

    expect((int) ($rivals[1] ?? 0))->toBe((int) config('game.race.opponents'))
        ->and((int) ($laps[1] ?? 0))->toBe((int) config('game.race.total_laps'))
        ->and((int) ($penalty[1] ?? 0) * 1000)->toBe((int) config('game.race.penalty_ms'));
});

it('иска вход за запис на състезание', function () {
    $this->postJson('/game/race', racePayload())->assertUnauthorized();
});

it('записва състезанието като pending, смята наказанията и пуска валидацията', function () {
    $user = User::factory()->create(['name' => 'Пилот']);

    $this->actingAs($user)
        ->postJson('/game/race', racePayload())
        ->assertOk()
        ->assertJson([
            // 360 s + 2 × 5 s наказание — общото време го смята сървърът.
            'total_ms' => 370000,
            'personal_best' => true,
            'rank' => 1,
            'user_best_ms' => 370000,
        ])
        ->assertJsonPath('top.0.name', 'Пилот')
        ->assertJsonPath('top.0.is_you', true);

    $record = GameRaceRecord::query()->sole();

    expect($record->verify_status)->toBe('pending')
        ->and($record->total_ms)->toBe(370000)
        ->and($record->race_version)->toBe((int) config('game.race_version'));

    Queue::assertPushed(
        ValidateGameRaceJob::class,
        fn (ValidateGameRaceJob $job): bool => $job->recordId === $record->id,
    );
});

it('не приема общо време от клиента', function () {
    $user = User::factory()->create();

    $this->actingAs($user)
        ->postJson('/game/race', racePayload(['penalties' => 0, 'total_ms' => 1]))
        ->assertOk()
        ->assertJsonPath('total_ms', 360000);
});

it('по-бавно състезание не е личен рекорд и не сваля най-доброто', function () {
    $user = User::factory()->create();

    $this->actingAs($user)->postJson('/game/race', racePayload(['penalties' => 0]))->assertOk();

    $this->actingAs($user)
        ->postJson('/game/race', racePayload(['race_ms' => 400000, 'penalties' => 0]))
        ->assertOk()
        ->assertJson(['personal_best' => false, 'user_best_ms' => 360000]);
});

it('отхвърля невалиден запис на състезание', function (array $overrides, string $field) {
    $user = User::factory()->create();

    $this->actingAs($user)
        ->postJson('/game/race', racePayload($overrides))
        ->assertJsonValidationErrors($field);

    expect(GameRaceRecord::query()->count())->toBe(0);
})->with([
    'без трейс' => [['trace' => null], 'trace'],
    'стари правила' => [['race_version' => 0], 'race_version'],
    'стара физика' => [['sim_version' => 2], 'sim_version'],
    'непозната писта' => [['track' => 'nope'], 'track'],
    'позиция извън решетката' => [['position' => 7], 'position'],
    'отрицателни наказания' => [['penalties' => -1], 'penalties'],
    // 3 обиколки Монца (~5.8 km) под 3 минути надхвърлят максималната скорост.
    'неправдоподобно бързо' => [['race_ms' => 150000], 'race_ms'],
]);

it('класацията „Състезание" е по най-доброто общо време на потребител', function () {
    $alice = User::factory()->create(['name' => 'Алиса']);
    $bob = User::factory()->create(['name' => 'Боби']);

    GameRaceRecord::factory()->for($bob)->create(['total_ms' => 365000]);
    GameRaceRecord::factory()->for($alice)->create(['total_ms' => 380000]);
    GameRaceRecord::factory()->for($alice)->create(['total_ms' => 361000]);

    $this->actingAs($alice)
        ->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonCount(2, 'race_top')
        ->assertJsonPath('race_top.0.name', 'Алиса')
        ->assertJsonPath('race_top.0.total_ms', 361000)
        ->assertJsonPath('race_top.0.is_you', true)
        ->assertJsonPath('race_top.1.name', 'Боби')
        ->assertJsonPath('user_race_best_ms', 361000);
});

it('отхвърлените и старите състезания не се броят', function () {
    $honest = User::factory()->create(['name' => 'Честният']);
    $cheat = User::factory()->create(['name' => 'Хитрецът']);
    $legacy = User::factory()->create(['name' => 'Старият']);

    GameRaceRecord::factory()->for($honest)->create(['total_ms' => 370000, 'verify_status' => 'pending']);
    GameRaceRecord::factory()->for($cheat)->create(['total_ms' => 200000, 'verify_status' => 'rejected']);
    GameRaceRecord::factory()->for($legacy)->create(['total_ms' => 300000, 'race_version' => 0]);

    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonCount(1, 'race_top')
        ->assertJsonPath('race_top.0.name', 'Честният')
        ->assertJsonPath('user_race_best_ms', null);
});

it('класацията казва кой има дух за задочна битка', function () {
    $ghosted = User::factory()->create(['name' => 'С дух']);
    $plain = User::factory()->create(['name' => 'Без дух']);

    GameRaceRecord::factory()->for($ghosted)->create(['total_ms' => 360000, 'ghost_frames' => 'кадри', 'race_ticks' => 43200]);
    GameRaceRecord::factory()->for($plain)->create(['total_ms' => 370000]);

    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonPath('race_top.0.user_id', $ghosted->id)
        ->assertJsonPath('race_top.0.has_ghost', true)
        ->assertJsonPath('race_top.1.has_ghost', false);
});

it('сервира духа на най-доброто състезание с кадри', function () {
    $user = User::factory()->create(['name' => 'Съперник']);
    // По-бързо, но без кадри (напр. кадрите паднаха над тавана).
    GameRaceRecord::factory()->for($user)->create(['total_ms' => 350000]);
    GameRaceRecord::factory()->for($user)->create([
        'race_ms' => 355000,
        'penalties' => 1,
        'total_ms' => 360000,
        'ghost_frames' => 'кадри-360',
        'race_ticks' => 42600,
    ]);

    $this->getJson("/game/race-ghost/monza/{$user->id}")
        ->assertOk()
        ->assertJson([
            'v' => (int) config('game.sim_version'),
            'rv' => (int) config('game.race_version'),
            'race_ms' => 355000,
            'penalties' => 1,
            'total_ms' => 360000,
            'race_ticks' => 42600,
            'frames' => 'кадри-360',
            'name' => 'Съперник',
        ]);
});

it('духът на състезание е 404 без кадри, при отхвърлено или непозната писта', function () {
    $user = User::factory()->create();
    GameRaceRecord::factory()->for($user)->create(['total_ms' => 360000]);
    GameRaceRecord::factory()->for($user)->create([
        'total_ms' => 300000,
        'verify_status' => 'rejected',
        'ghost_frames' => 'фалшиви-кадри',
    ]);

    $this->getJson("/game/race-ghost/monza/{$user->id}")->assertNotFound();
    $this->getJson("/game/race-ghost/nope/{$user->id}")->assertNotFound();
});

it('състезанията и обиколките са отделни класации', function () {
    $racer = User::factory()->create(['name' => 'Състезател']);
    $solo = User::factory()->create(['name' => 'Соло']);

    GameRaceRecord::factory()->for($racer)->create();
    GameLapRecord::factory()->for($solo)->create(['lap_ms' => 90000]);

    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonCount(1, 'top')
        ->assertJsonPath('top.0.name', 'Соло')
        ->assertJsonCount(1, 'race_top')
        ->assertJsonPath('race_top.0.name', 'Състезател');
});

// ── Boards per level and format (W3.4; owner answer 18.10: ranking per level) ──

it('подрежда бордовете от най-трудния: Шампион · Пълно … Новак · Спринт', function () {
    $boards = array_map(
        fn (array $board): string => RaceLeaderboardService::boardKey($board['level'], $board['laps']),
        app(RaceLeaderboardService::class)->boards(),
    );

    expect($boards)->toBe(['champion-3', 'champion-1', 'pilot-3', 'pilot-1', 'novak-3', 'novak-1']);
});

it('сървърът познава същите нива и формати като race.js', function () {
    $source = (string) file_get_contents(resource_path('js/game/race.js'));

    // The level table's own keys, one per line at the first indent.
    preg_match('/export const RACE_LEVELS\s*=\s*(?:Object\.freeze\()?\{(.*?)\n\}/s', $source, $block);
    preg_match_all('/^\s{4}(\w+)\s*:/m', $block[1] ?? '', $levels);

    // The formats: lap counts, or the RACE_TOTAL_LAPS constant itself.
    preg_match('/export const RACE_FORMAT_LAPS\s*=\s*(?:Object\.freeze\()?\[([^\]]*)\]/', $source, $formats);
    preg_match('/export const RACE_TOTAL_LAPS\s*=\s*(\d+)\s*;/', $source, $totalLaps);
    $laps = array_map(
        fn (string $item): int => trim($item) === 'RACE_TOTAL_LAPS' ? (int) ($totalLaps[1] ?? 0) : (int) trim($item),
        explode(',', $formats[1] ?? ''),
    );

    $serverLevels = array_keys((array) config('game.race.levels'));
    $serverLaps = array_map('intval', (array) config('game.race.formats'));
    sort($serverLevels);
    sort($serverLaps);
    sort($levels[1]);
    sort($laps);

    expect($levels[1])->toBe($serverLevels)
        ->and($laps)->toBe($serverLaps);
})->skip(
    fn (): bool => ! str_contains((string) file_get_contents(resource_path('js/game/race.js')), 'RACE_LEVELS'),
    'race.js has no RACE_LEVELS yet (RACE lands it at R0).',
);

it('записва състезанието на борда му и го класира само там', function () {
    $user = User::factory()->create(['name' => 'Новакът']);
    // Faster, but a 3-lap Шампион total: another board.
    GameRaceRecord::factory()->for(User::factory()->create(['name' => 'Шампионът']))->create(['total_ms' => 100000]);

    $this->actingAs($user)
        ->postJson('/game/race', racePayload(['level' => 'novak', 'laps' => 1, 'race_ms' => 120000, 'penalties' => 0]))
        ->assertOk()
        ->assertJson([
            'total_ms' => 120000,
            'personal_best' => true,
            'rank' => 1,
            'user_best_ms' => 120000,
            'board' => 'novak-1',
        ])
        ->assertJsonCount(1, 'top')
        ->assertJsonPath('top.0.name', 'Новакът');

    $record = GameRaceRecord::query()->where('user_id', $user->id)->sole();

    expect($record->level)->toBe('novak')
        ->and($record->laps)->toBe(1);
});

it('без ниво и формат състезанието е днешното: Шампион, 3 обиколки', function () {
    $user = User::factory()->create();

    $this->actingAs($user)
        ->postJson('/game/race', racePayload())
        ->assertOk()
        ->assertJsonPath('board', 'champion-3');

    expect(GameRaceRecord::query()->sole())
        ->level->toBe('champion')
        ->laps->toBe(3);
});

it('отхвърля непознато ниво или формат', function (array $overrides, string $field) {
    $this->actingAs(User::factory()->create())
        ->postJson('/game/race', racePayload($overrides))
        ->assertJsonValidationErrors($field);

    expect(GameRaceRecord::query()->count())->toBe(0);
})->with([
    'непознато ниво' => [['level' => 'legend'], 'level'],
    'ниво с главна буква' => [['level' => 'Novak'], 'level'],
    'две обиколки' => [['laps' => 2], 'laps'],
    'обиколки като текст' => [['laps' => 'три'], 'laps'],
]);

it('мери физическия праг по обиколките на формата', function (int $laps, int $raceMs, bool $accepted) {
    // Monza is 5,788 m: one lap at 92 m/s takes 62.9 s, three take 188.7 s.
    $response = $this->actingAs(User::factory()->create())
        ->postJson('/game/race', racePayload(['level' => 'novak', 'laps' => $laps, 'race_ms' => $raceMs]));

    $accepted ? $response->assertOk() : $response->assertJsonValidationErrors('race_ms');
})->with([
    'a 2-minute sprint' => [1, 120000, true],
    'the same 2 minutes for three laps' => [3, 120000, false],
    'a 40-second sprint' => [1, 40000, false],
]);

it('класацията връща избрания борд и колко играчи има всеки борд', function () {
    $viewer = User::factory()->create(['name' => 'Зрител']);
    $other = User::factory()->create(['name' => 'Друг']);

    GameRaceRecord::factory()->for($viewer)->board('novak', 1)->create(['total_ms' => 125000]);
    GameRaceRecord::factory()->for($viewer)->board('novak', 1)->create(['total_ms' => 121000]);
    GameRaceRecord::factory()->for($other)->board('novak', 1)->create(['total_ms' => 119000]);
    GameRaceRecord::factory()->for($other)->create(['total_ms' => 360000]);
    // Off the boards: rejected, and another track.
    GameRaceRecord::factory()->board('pilot', 3)->create(['total_ms' => 300000, 'verify_status' => 'rejected']);
    GameRaceRecord::factory()->board('pilot', 3)->create(['track_slug' => 'spa', 'total_ms' => 300000]);

    $this->actingAs($viewer)
        ->getJson('/game/leaderboard/monza?race_level=novak&race_laps=1')
        ->assertOk()
        ->assertJsonPath('race_board', 'novak-1')
        ->assertJsonCount(2, 'race_top')
        ->assertJsonPath('race_top.0.name', 'Друг')
        ->assertJsonPath('race_top.1.total_ms', 121000)
        ->assertJsonPath('race_top.1.is_you', true)
        ->assertJsonPath('user_race_best_ms', 121000)
        ->assertJsonPath('race_boards', [
            'champion-3' => 1,
            'champion-1' => 0,
            'pilot-3' => 0,
            'pilot-1' => 0,
            'novak-3' => 0,
            'novak-1' => 2,
        ]);

    // The page that names no board (today's) still gets today's race.
    $this->actingAs($viewer)
        ->getJson('/game/leaderboard/monza')
        ->assertJsonPath('race_board', 'champion-3')
        ->assertJsonCount(1, 'race_top')
        ->assertJsonPath('race_top.0.name', 'Друг')
        ->assertJsonPath('user_race_best_ms', null);
});

it('непознат борд в заявката връща днешния, а не грешка', function (string $query) {
    GameRaceRecord::factory()->create(['total_ms' => 360000]);

    $this->getJson("/game/leaderboard/monza?{$query}")
        ->assertOk()
        ->assertJsonPath('race_board', 'champion-3')
        ->assertJsonCount(1, 'race_top');
})->with([
    'race_level=legend&race_laps=7',
    'race_level[]=novak&race_laps=1.5',
    'race_laps=1e1',
]);

it('сервира духа на състезание от поискания борд', function () {
    $user = User::factory()->create(['name' => 'Съперник']);
    GameRaceRecord::factory()->for($user)->create([
        'race_ms' => 355000, 'penalties' => 1, 'total_ms' => 360000, 'ghost_frames' => 'кадри-шампион', 'race_ticks' => 42600,
    ]);
    GameRaceRecord::factory()->for($user)->board('novak', 1)->create([
        'race_ms' => 118000, 'penalties' => 0, 'total_ms' => 118000, 'ghost_frames' => 'кадри-новак', 'race_ticks' => 14160,
    ]);

    $this->getJson("/game/race-ghost/monza/{$user->id}?race_level=novak&race_laps=1")
        ->assertOk()
        ->assertJson(['level' => 'novak', 'laps' => 1, 'total_ms' => 118000, 'frames' => 'кадри-новак']);

    $this->getJson("/game/race-ghost/monza/{$user->id}")
        ->assertOk()
        ->assertJson(['level' => 'champion', 'laps' => 3, 'total_ms' => 360000, 'frames' => 'кадри-шампион']);

    $this->getJson("/game/race-ghost/monza/{$user->id}?race_level=pilot&race_laps=3")->assertNotFound();
});

it('най-трудният непразен борд е заглавният', function () {
    $service = app(RaceLeaderboardService::class);
    $weekStart = now()->subDays(3);

    expect($service->headlineBoard('monza'))->toBeNull();

    GameRaceRecord::factory()->board('novak', 3)->create(['total_ms' => 300000]);
    expect($service->headlineBoard('monza'))->toBe(['level' => 'novak', 'laps' => 3]);

    // Пилот · Спринт is harder than Новак · Пълно: the level comes first.
    GameRaceRecord::factory()->board('pilot', 1)->create(['total_ms' => 130000]);
    expect($service->headlineBoard('monza'))->toBe(['level' => 'pilot', 'laps' => 1]);

    // Older than the week, pending, rejected and other tracks.
    GameRaceRecord::factory()->board('champion', 3)->create(['created_at' => now()->subDays(10)]);
    GameRaceRecord::factory()->board('champion', 1)->create(['verify_status' => 'pending']);
    GameRaceRecord::factory()->board('champion', 1)->create(['verify_status' => 'rejected', 'track_slug' => 'spa']);

    expect($service->headlineBoard('monza'))->toBe(['level' => 'champion', 'laps' => 3])
        ->and($service->headlineBoard('monza', $weekStart))->toBe(['level' => 'champion', 'laps' => 1])
        ->and($service->headlineBoard('monza', $weekStart, verifiedOnly: true))->toBe(['level' => 'pilot', 'laps' => 1])
        ->and($service->headlineBoard('spa'))->toBeNull()
        ->and($service->boardLabel('pilot', 1))->toBe('Пилот, 1 обиколка')
        ->and($service->boardLabel('champion', 3))->toBe('Шампион, 3 обиколки');
});

/*
 * Release gate (W3.4). The weekly digest mail and the home teaser widget
 * are in no W3 ownership table, and both print a fixed lap count for the
 * week's race. That is right only while every race is Шампион · Пълно. Once
 * Game.js races per board (its race carries totalLaps), the headline race
 * can be a 1-lap Новак sprint, so both must print the board's label from
 * the server (board_label) in the same change. Skipped until then; when it
 * fails, those two templates still print the fixed count.
 */
$gameJsHasNoRaceBoards = fn (): bool => ! str_contains((string) file_get_contents(resource_path('js/game/Game.js')), 'totalLaps');

it('пощата и началната страница назовават борда на състезанието, щом играта кара по бордове', function () {
    $season = Season::factory()->create(['is_current' => true, 'year' => 2026]);
    $baku = Race::factory()->create([
        'season_id' => $season->id,
        'jolpica_id' => 'baku',
        'circuit' => 'Baku City Circuit',
        'race_datetime_utc' => now()->subHours(5),
        'qualifying_datetime_utc' => now()->subDay(),
    ]);
    GameRaceRecord::factory()->board('novak', 1)->create([
        'user_id' => User::factory()->create(['name' => 'Мария Новакова'])->id,
        'track_slug' => 'baku',
        'total_ms' => 100000,
    ]);

    $blocks = app(GameMailBlocks::class);
    $mail = new WeeklyDigestMail($baku, [], [], game: $blocks->forRecipient($blocks->digest($baku, null), null));
    $teaser = (string) file_get_contents(resource_path('js/Components/Homepage/GameTeaserWidget.vue'));

    expect(strip_tags($mail->render()))->toContain('(Новак, 1 обиколка срещу 5 съперници)')
        ->and($teaser)->toContain('board_label')
        ->and($teaser)->not->toContain('race_winner.laps ?? 3');
})->skip($gameJsHasNoRaceBoards, 'Game.js does not race per board yet (INT-b); the digest and the teaser must name the board when it does.');
