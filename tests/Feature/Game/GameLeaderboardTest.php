<?php

declare(strict_types=1);

use App\Jobs\ValidateGameLapJob;
use App\Models\GameLapRecord;
use App\Models\Race;
use App\Models\Season;
use App\Models\User;
use App\Services\Game\LeaderboardService;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Queue;

beforeEach(function () {
    config(['features.game' => true]);

    // Трейсът вече е задължителен → всеки POST пуска ValidateGameLapJob.
    // На sync опашката job-ът би тръгнал ИНЛАЙН и би викал node срещу
    // фиктивните трейсове — фалшив за тези тестове (e2e го покрива отделно).
    Queue::fake();
});

it('пази еднаква SIM версия в браузъра и сървърната класация', function () {
    $source = (string) file_get_contents(resource_path('js/game/sim.js'));
    preg_match('/export const SIM_VERSION\s*=\s*(\d+)\s*;/', $source, $matches);

    expect($matches[1] ?? null)->not->toBeNull()
        ->and((int) $matches[1])->toBe((int) config('game.sim_version'));
});

it('връща 404 за класацията когато флагът е изключен', function () {
    config(['features.game' => false]);

    $this->getJson('/game/leaderboard/monza')->assertNotFound();
});

it('връща 404 за непозната писта', function () {
    $this->getJson('/game/leaderboard/nonsense')->assertNotFound();
});

it('показва празни рекорди в началото', function () {
    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJson([
            'bests' => ['lap_ms' => null, 'sectors_ms' => [null, null, null]],
            'top' => [],
            'authenticated' => false,
        ]);
});

it('нулира класацията, профилите и духовете при нова SIM версия', function () {
    $legacy = User::factory()->create(['name' => 'Стар рекорд']);
    $current = User::factory()->create(['name' => 'SIM v3']);

    GameLapRecord::factory()->for($legacy)->create([
        'lap_ms' => 80000,
        'sim_version' => 2,
        'verify_status' => 'verified',
        'ghost_frames' => 'стари-кадри',
        'lap_ticks' => 9600,
    ]);
    GameLapRecord::factory()->for($current)->create([
        'lap_ms' => 90000,
        'verify_status' => 'verified',
        'ghost_frames' => 'v3-кадри',
        'lap_ticks' => 10800,
    ]);

    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonPath('bests.lap_ms', 90000)
        // Boards print the short public name („SIM v3" → „SIM V.").
        ->assertJsonPath('top.0.name', 'SIM V.')
        ->assertJsonMissing(['name' => 'Стар Р.']);

    $this->getJson("/game/ghost/monza/{$legacy->id}")->assertNotFound();
    $this->getJson("/game/ghost/monza/{$current->id}")
        ->assertOk()
        ->assertJsonPath('v', (int) config('game.sim_version'));

    $stats = app(LeaderboardService::class)->profileStats($legacy);
    expect($stats['tracks_played'])->toBe(0);
});

it('иска вход за запис на обиколка', function () {
    $this->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 90000,
        'sectors' => [30000, 30000, 30000],
    ])->assertUnauthorized();
});

it('валидира че секторите съставят обиколката', function () {
    $user = User::factory()->create();

    $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 90000,
        'sectors' => [10000, 10000, 10000],
    ])->assertJsonValidationErrors('sectors');
});

it('отхвърля непозната писта при запис', function () {
    $user = User::factory()->create();

    $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'nope',
        'lap_ms' => 90000,
        'sectors' => [30000, 30000, 30000],
    ])->assertJsonValidationErrors('track');
});

it('отхвърля сектори които не са списък (не гърми с 500)', function () {
    $user = User::factory()->create();

    // Асоциативен обект с 3 елемента минаваше `array|size:3`, после record()
    // четеше индекси 0/1/2 → NULL в NOT NULL колони → 500.
    $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 90000,
        'sectors' => ['a' => 30000, 'b' => 30000, 'c' => 30000],
    ])->assertStatus(422);
});

it('отхвърля сектори с разбъркани ключове (без байпас на прага)', function () {
    $user = User::factory()->create();

    // {"2":..,"0":..,"1":..} минава rules() (ключове 0/1/2 налични), но е
    // не-списък → трябва да се отхвърли, иначе прагът/сумата се байпасват и
    // фабрикувана 10-секундна обиколка минава.
    $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 10000,
        'sectors' => ['2' => 3000, '0' => 3000, '1' => 4000],
    ])->assertJsonValidationErrors('sectors');

    expect(GameLapRecord::query()->count())->toBe(0);
});

it('отхвърля неправдоподобно бързо време за пистата', function () {
    $user = User::factory()->create();

    // 11 s за Монца (5788 m) е под дължина/макс. скорост → физически невъзможно.
    $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 11000,
        'sectors' => [3000, 4000, 4000],
    ])->assertJsonValidationErrors('lap_ms');
});

it('записва първата обиколка като лилава на пистата и лична', function () {
    $user = User::factory()->create();

    $response = $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 90000,
        'sectors' => [28000, 31000, 31000],
        'trace' => sprintf('{"v":%d,"start":{},"inputs":"AAAA"}', config('game.sim_version')),
        'sim_version' => (int) config('game.sim_version'),
    ])->assertOk();

    $response->assertJson([
        'purple_lap' => true,
        'purple_sectors' => [true, true, true],
        'personal_best' => true,
        'rank' => 1,
    ]);
    $response->assertJsonPath('bests.lap_ms', 90000);

    expect(GameLapRecord::query()->count())->toBe(1);
});

it('лилаво само за подобрените полета и пази идеалната обиколка', function () {
    $user = User::factory()->create();

    // Еталонна обиколка.
    $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 90000,
        'sectors' => [30000, 30000, 30000],
        'trace' => sprintf('{"v":%d,"start":{},"inputs":"AAAA"}', config('game.sim_version')),
        'sim_version' => (int) config('game.sim_version'),
    ])->assertOk();

    // По-бърз S1, по-бавен S3, по-добра обиколка общо.
    $response = $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 89000,
        'sectors' => [28000, 30000, 31000],
        'trace' => sprintf('{"v":%d,"start":{},"inputs":"AAAA"}', config('game.sim_version')),
        'sim_version' => (int) config('game.sim_version'),
    ])->assertOk();

    $response->assertJson([
        'purple_lap' => true,
        'purple_sectors' => [true, false, false],
        // Зелено = личен рекорд: S1 подобрен, S2 изравнен (≤), S3 по-бавен.
        'green_sectors' => [true, true, false],
        'personal_best' => true,
    ]);

    // Лилавият S3 остава от първата обиколка — секторните рекорди са независими.
    $response->assertJsonPath('bests.sectors_ms', [28000, 30000, 30000]);
    $response->assertJsonPath('bests.lap_ms', 89000);
    // Личните рекорди по сектори (за зелено/жълто спрямо себе си).
    $response->assertJsonPath('user_bests.sectors_ms', [28000, 30000, 30000]);
});

it('връща личните рекорди на влезлия през класацията', function () {
    $user = User::factory()->create();
    GameLapRecord::factory()->for($user)->create([
        'lap_ms' => 91000,
        'sector1_ms' => 30000,
        'sector2_ms' => 30000,
        'sector3_ms' => 31000,
    ]);

    $this->actingAs($user)
        ->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonPath('user_bests.lap_ms', 91000)
        ->assertJsonPath('user_bests.sectors_ms', [30000, 30000, 31000]);
});

it('по-бавна обиколка не е нито лилава, нито личен рекорд', function () {
    $user = User::factory()->create();

    $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 88000,
        'sectors' => [29000, 29000, 30000],
        'trace' => sprintf('{"v":%d,"start":{},"inputs":"AAAA"}', config('game.sim_version')),
        'sim_version' => (int) config('game.sim_version'),
    ])->assertOk();

    $response = $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 95000,
        'sectors' => [31000, 32000, 32000],
        'trace' => sprintf('{"v":%d,"start":{},"inputs":"AAAA"}', config('game.sim_version')),
        'sim_version' => (int) config('game.sim_version'),
    ])->assertOk();

    $response->assertJson([
        'purple_lap' => false,
        'purple_sectors' => [false, false, false],
        'personal_best' => false,
    ]);
});

it('нарежда класацията и маркира твоя ред', function () {
    $alice = User::factory()->create(['name' => 'Алиса']);
    $bob = User::factory()->create(['name' => 'Боби']);

    GameLapRecord::factory()->for($bob)->create(['lap_ms' => 95000]);
    GameLapRecord::factory()->for($alice)->create(['lap_ms' => 92000]);

    $this->actingAs($alice)
        ->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonPath('top.0.name', 'Алиса')
        ->assertJsonPath('top.0.lap_ms', 92000)
        ->assertJsonPath('top.0.is_you', true)
        ->assertJsonPath('top.1.name', 'Боби')
        ->assertJsonPath('top.1.is_you', false)
        ->assertJsonPath('authenticated', true);
});

it('пази трейса, маркира pending и пуска валидиращия job', function () {
    $user = User::factory()->create();

    $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 90000,
        'sectors' => [30000, 30000, 30000],
        'trace' => sprintf('{"v":%d,"start":{},"inputs":"AAA="}', config('game.sim_version')),
        'sim_version' => (int) config('game.sim_version'),
    ])->assertOk();

    $record = GameLapRecord::query()->firstOrFail();

    expect($record->input_trace)->not->toBeNull()
        ->and($record->verify_status)->toBe('pending')
        ->and($record->sim_version)->toBe((int) config('game.sim_version'));

    Queue::assertPushed(
        ValidateGameLapJob::class,
        fn (ValidateGameLapJob $job): bool => $job->recordId === $record->id,
    );
});

it('отхвърля запис без трейс — валидацията не е по желание', function () {
    $user = User::factory()->create();

    $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 90000,
        'sectors' => [30000, 30000, 30000],
    ])->assertJsonValidationErrors(['trace', 'sim_version']);

    expect(GameLapRecord::query()->count())->toBe(0);
});

it('отхвърля запис от стара версия на симулацията', function () {
    $user = User::factory()->create();

    $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 90000,
        'sectors' => [30000, 30000, 30000],
        'trace' => '{"v":2,"start":{},"inputs":"AAA="}',
        'sim_version' => 2,
    ])->assertJsonValidationErrors('sim_version');

    expect(GameLapRecord::query()->count())->toBe(0);
});

it('отхвърлените от преиграването обиколки изчезват от класацията', function () {
    $honest = User::factory()->create(['name' => 'Честният']);
    $cheat = User::factory()->create(['name' => 'Хитрецът']);

    GameLapRecord::factory()->for($honest)->create(['lap_ms' => 92000]);
    GameLapRecord::factory()->for($cheat)->create([
        'lap_ms' => 60000,
        'verify_status' => 'rejected',
    ]);

    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonPath('bests.lap_ms', 92000)
        ->assertJsonPath('top.0.name', 'Честният')
        ->assertJsonMissing(['name' => 'Хитрецът']);
});

it('класацията носи user_id и has_ghost за дуелите', function () {
    $user = User::factory()->create(['name' => 'Духчо']);
    GameLapRecord::factory()->for($user)->create([
        'lap_ms' => 91000,
        'verify_status' => 'verified',
        'ghost_frames' => 'кадри-base64',
        'lap_ticks' => 10920,
    ]);

    // Без кадри → без дуел бутон.
    $ghostless = User::factory()->create(['name' => 'Безплътния']);
    GameLapRecord::factory()->for($ghostless)->create(['lap_ms' => 95000]);

    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonPath('top.0.user_id', $user->id)
        ->assertJsonPath('top.0.has_ghost', true)
        ->assertJsonPath('top.1.user_id', $ghostless->id)
        ->assertJsonPath('top.1.has_ghost', false);
});

it('духът е най-бързата обиколка С кадри, дори по-бърза без кадри да съществува', function () {
    $user = User::factory()->create();
    // По-бърза, но без кадри (стар запис отпреди фийчъра).
    GameLapRecord::factory()->for($user)->create(['lap_ms' => 88000, 'verify_status' => 'verified']);
    GameLapRecord::factory()->for($user)->create([
        'lap_ms' => 90000,
        'sim_version' => (int) config('game.sim_version'),
        'verify_status' => 'verified',
        'ghost_frames' => 'кадри-на-90',
        'lap_ticks' => 10800,
    ]);

    $this->getJson("/game/ghost/monza/{$user->id}")
        ->assertOk()
        ->assertJsonPath('lap_ms', 90000)
        ->assertJsonPath('frames', 'кадри-на-90');
});

it('сервира духа на потребител за дуел', function () {
    $user = User::factory()->create(['name' => 'Призрак']);
    GameLapRecord::factory()->for($user)->create([
        'lap_ms' => 90500,
        'sim_version' => (int) config('game.sim_version'),
        'verify_status' => 'verified',
        'ghost_frames' => 'кадри-base64',
        'lap_ticks' => 10860,
    ]);

    $this->getJson("/game/ghost/monza/{$user->id}")
        ->assertOk()
        ->assertJson([
            'v' => (int) config('game.sim_version'),
            'lap_ms' => 90500,
            'lap_ticks' => 10860,
            'frames' => 'кадри-base64',
            'name' => 'Призрак',
        ]);
});

it('духът е 404 без кадри или за непозната писта', function () {
    $user = User::factory()->create();
    GameLapRecord::factory()->for($user)->create(['lap_ms' => 90500]);

    $this->getJson("/game/ghost/monza/{$user->id}")->assertNotFound();
    $this->getJson("/game/ghost/nope/{$user->id}")->assertNotFound();
});

it('отхвърлен запис не сервира дух', function () {
    $user = User::factory()->create();
    GameLapRecord::factory()->for($user)->create([
        'lap_ms' => 60000,
        'verify_status' => 'rejected',
        'ghost_frames' => 'фалшиви-кадри',
    ]);

    $this->getJson("/game/ghost/monza/{$user->id}")->assertNotFound();
});

it('pending обиколката се брои веднага, а error — чак след ново преиграване', function () {
    $user = User::factory()->create();

    GameLapRecord::factory()->for($user)->create(['lap_ms' => 91000, 'verify_status' => 'pending']);
    // Our replay failed: nobody knows whether this time is true.
    $unverified = GameLapRecord::factory()->for($user)->create(['lap_ms' => 63000, 'verify_status' => 'error']);
    $alone = GameLapRecord::factory()->create(['lap_ms' => 64000, 'verify_status' => 'error']);

    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonPath('bests.lap_ms', 91000)
        ->assertJsonPath('top.0.lap_ms', 91000)
        ->assertJsonPath('total', 1);

    $unverified->update(['verify_status' => 'verified']);
    $alone->update(['verify_status' => 'rejected']);

    $this->getJson('/game/leaderboard/monza')
        ->assertJsonPath('bests.lap_ms', 63000)
        ->assertJsonPath('total', 1);
});

it('всеки ред носи как е карана най-добрата му обиколка', function () {
    $keys = User::factory()->create(['name' => 'Клавиатура']);
    $pad = User::factory()->create(['name' => 'Геймпад']);
    $waiting = User::factory()->create(['name' => 'Чакащ']);

    GameLapRecord::factory()->for($keys)->create(['lap_ms' => 90000, 'verify_status' => 'verified', 'steer_class' => 'digital']);
    GameLapRecord::factory()->for($pad)->create(['lap_ms' => 91000, 'verify_status' => 'verified', 'steer_class' => 'analog']);
    // The replay has not run yet, so the best lap has no class; the slower,
    // replayed lap's class must not stand in for it.
    GameLapRecord::factory()->for($waiting)->create(['lap_ms' => 92000, 'verify_status' => 'pending']);
    GameLapRecord::factory()->for($waiting)->create(['lap_ms' => 96000, 'verify_status' => 'verified', 'steer_class' => 'digital']);

    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonPath('top.0.user_id', $keys->id)
        ->assertJsonPath('top.0.steer_class', 'digital')
        ->assertJsonPath('top.1.user_id', $pad->id)
        ->assertJsonPath('top.1.steer_class', 'analog')
        ->assertJsonPath('top.2.user_id', $waiting->id)
        ->assertJsonPath('top.2.lap_ms', 92000)
        ->assertJsonPath('top.2.steer_class', null);
});

it('класът идва от по-бързата обиколка, а при равно време от по-новата', function () {
    $mixed = User::factory()->create();
    GameLapRecord::factory()->for($mixed)->create(['lap_ms' => 93000, 'verify_status' => 'verified', 'steer_class' => 'digital']);
    GameLapRecord::factory()->for($mixed)->create(['lap_ms' => 90000, 'verify_status' => 'verified', 'steer_class' => 'analog']);

    $tied = User::factory()->create();
    GameLapRecord::factory()->for($tied)->create(['lap_ms' => 94000, 'verify_status' => 'verified', 'steer_class' => 'analog']);
    GameLapRecord::factory()->for($tied)->create(['lap_ms' => 94000, 'verify_status' => 'verified', 'steer_class' => 'digital']);

    $top = app(LeaderboardService::class)->topLaps('monza');

    expect($top->pluck('steer_class', 'user_id')->all())->toBe([
        $mixed->id => 'analog',
        $tied->id => 'digital',
    ]);
});

it('седмичният ред носи класа на най-добрата обиколка от седмицата', function () {
    $season = Season::factory()->create(['year' => 2026]);
    Race::factory()->create([
        'season_id' => $season->id,
        'jolpica_id' => 'monza',
        'circuit' => 'Autodromo Nazionale di Monza',
        'race_datetime_utc' => '2026-09-06 13:00:00',
        'qualifying_datetime_utc' => '2026-09-05 14:00:00',
    ]);
    // Friday of the race week, which opened on Wednesday 02.09.
    $this->travelTo(Carbon::parse('2026-09-04 10:00:00', 'UTC'));

    $user = User::factory()->create();
    GameLapRecord::factory()->for($user)->create([
        'lap_ms' => 90000, 'verify_status' => 'verified', 'steer_class' => 'analog', 'created_at' => '2026-08-20 10:00:00',
    ]);
    GameLapRecord::factory()->for($user)->create([
        'lap_ms' => 92000, 'verify_status' => 'verified', 'steer_class' => 'digital', 'created_at' => '2026-09-03 18:00:00',
    ]);

    $this->getJson('/game/leaderboard/monza')
        ->assertOk()
        ->assertJsonPath('top.0.lap_ms', 90000)
        ->assertJsonPath('top.0.steer_class', 'analog')
        ->assertJsonPath('weekly.0.lap_ms', 92000)
        ->assertJsonPath('weekly.0.steer_class', 'digital');
});

it('казва колко души има в класацията и брои новия веднага след записа', function () {
    $rival = User::factory()->create();
    GameLapRecord::factory()->for($rival)->create(['lap_ms' => 89000, 'verify_status' => 'verified', 'steer_class' => 'analog']);
    // Only a rejected lap: not on the board, so not in its size either.
    GameLapRecord::factory()->for(User::factory())->create(['lap_ms' => 60000, 'verify_status' => 'rejected']);

    $this->getJson('/game/leaderboard/monza')->assertOk()->assertJsonPath('total', 1);

    $user = User::factory()->create();

    $this->actingAs($user)->postJson('/game/lap', [
        'track' => 'monza',
        'lap_ms' => 90000,
        'sectors' => [30000, 30000, 30000],
        'trace' => sprintf('{"v":%d,"start":{},"inputs":"AAA="}', config('game.sim_version')),
        'sim_version' => (int) config('game.sim_version'),
    ])
        ->assertOk()
        ->assertJsonPath('rank', 2)
        ->assertJsonPath('total', 2)
        ->assertJsonPath('top.0.steer_class', 'analog')
        // The new lap waits for its replay (the job is faked): no class yet.
        ->assertJsonPath('top.1.user_id', $user->id)
        ->assertJsonPath('top.1.steer_class', null);

    $this->getJson('/game/leaderboard/monza')->assertJsonPath('total', 2);
});

it('прегледът за госта брои същите хора като размера на класацията', function () {
    GameLapRecord::factory()->for(User::factory())->create(['lap_ms' => 88000, 'verify_status' => 'verified']);
    GameLapRecord::factory()->for(User::factory())->create(['lap_ms' => 91000, 'verify_status' => 'review']);
    GameLapRecord::factory()->for(User::factory())->create(['lap_ms' => 60000, 'verify_status' => 'rejected']);

    $total = $this->getJson('/game/leaderboard/monza')->assertOk()->json('total');

    $this->postJson('/game/lap/preview', ['track' => 'monza', 'lap_ms' => 90000])
        ->assertOk()
        ->assertJson(['rank' => 2, 'ranked_users' => 2]);

    expect($total)->toBe(2);
});
