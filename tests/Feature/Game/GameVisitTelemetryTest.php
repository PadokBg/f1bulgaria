<?php

declare(strict_types=1);

use App\Filament\Resources\GamePlayers\Widgets\GameVisitsOverview;
use App\Models\GameVisit;
use App\Models\User;
use App\Services\Game\GameVisitRecorder;
use Carbon\CarbonImmutable;
use Illuminate\Http\Request;
use Illuminate\Support\Arr;
use Illuminate\Support\Facades\Schema;
use Livewire\Livewire;

/*
 * W4.18, the first minute in game_visits: the new kinds (abandon, replay,
 * clip, photo, story), the `data` a guest's start and a clip may carry, and
 * the page's 60-s post that fills the first minute into the start already
 * recorded without ever counting as another attempt.
 */

beforeEach(function () {
    config(['features.game' => true]);
    $this->travelTo(CarbonImmutable::parse('2026-12-15 12:00:00', 'Europe/Sofia'));
});

/**
 * @param  array<string, mixed>  $data
 * @return array<string, mixed>
 */
function guestStartPayload(array $data, string $track = 'monza'): array
{
    return ['kind' => 'start', 'track' => $track, 'device' => 'mobile', 'data' => $data];
}

it('записва новите видове с пистата — от гост и от регистриран', function (string $kind) {
    $payload = ['kind' => $kind, 'track' => 'monza', 'device' => 'mobile'];
    if ($kind === GameVisit::KIND_CLIP) {
        $payload['data'] = ['outcome' => 'downloaded'];
    }

    $this->postJson(route('game.visit.store'), $payload)->assertNoContent();
    $this->actingAs(User::factory()->create())->postJson(route('game.visit.store'), $payload)->assertNoContent();

    $visits = GameVisit::query()->orderBy('id')->get();

    expect($visits)->toHaveCount(2)
        ->and($visits->pluck('kind')->unique()->values()->all())->toBe([$kind])
        ->and($visits->pluck('track_slug')->unique()->values()->all())->toBe(['monza'])
        ->and($visits[0]->user_id)->toBeNull()
        ->and($visits[1]->user_id)->not->toBeNull()
        ->and($visits[0]->data)->toBe($kind === GameVisit::KIND_CLIP ? ['outcome' => 'downloaded'] : null);
})->with(GameVisit::ACTION_KINDS);

it('иска позната писта за всеки нов вид', function (string $kind) {
    $data = $kind === GameVisit::KIND_CLIP ? ['data' => ['outcome' => 'shared']] : [];

    $this->postJson(route('game.visit.store'), ['kind' => $kind, 'device' => 'desktop', ...$data])
        ->assertUnprocessable()
        ->assertJsonValidationErrors('track');
    $this->postJson(route('game.visit.store'), ['kind' => $kind, 'track' => 'nordschleife', 'device' => 'desktop', ...$data])
        ->assertUnprocessable()
        ->assertJsonValidationErrors('track');

    expect(GameVisit::query()->count())->toBe(0);
})->with(GameVisit::ACTION_KINDS);

it('не брои новите видове от бот, нито от админа', function () {
    $this->withHeader('User-Agent', 'Mozilla/5.0 (compatible; Googlebot/2.1)')
        ->postJson(route('game.visit.store'), ['kind' => 'abandon', 'track' => 'monza', 'device' => 'desktop'])
        ->assertNoContent();
    $this->flushHeaders();
    $this->actingAs(User::factory()->create(['is_admin' => true]))
        ->postJson(route('game.visit.store'), ['kind' => 'replay', 'track' => 'monza', 'device' => 'desktop'])
        ->assertNoContent();

    expect(GameVisit::query()->count())->toBe(0);
});

it('клипът казва какво е станало с него — само споделен, изтеглен или неуспешен', function () {
    foreach (GameVisit::CLIP_OUTCOMES as $outcome) {
        $this->postJson(route('game.visit.store'), ['kind' => 'clip', 'track' => 'spa', 'device' => 'mobile', 'data' => ['outcome' => $outcome]])
            ->assertNoContent();
    }

    $this->postJson(route('game.visit.store'), ['kind' => 'clip', 'track' => 'spa', 'device' => 'mobile'])
        ->assertUnprocessable()
        ->assertJsonValidationErrors('data');
    $this->postJson(route('game.visit.store'), ['kind' => 'clip', 'track' => 'spa', 'device' => 'mobile', 'data' => ['outcome' => 'posted']])
        ->assertUnprocessable()
        ->assertJsonValidationErrors('data.outcome');
    $this->postJson(route('game.visit.store'), ['kind' => 'clip', 'track' => 'spa', 'device' => 'mobile', 'data' => ['outcome' => 'shared', 'url' => 'https://example.com/clip.mp4']])
        ->assertUnprocessable()
        ->assertJsonValidationErrors('data');

    expect(GameVisit::query()->orderBy('id')->pluck('data')->all())
        ->toBe([['outcome' => 'shared'], ['outcome' => 'downloaded'], ['outcome' => 'failed']]);
});

it('пази времената за зареждане на гост-старта, закръглени до 100 ms, без празните', function () {
    $this->postJson(route('game.visit.store'), guestStartPayload([
        'load_ms' => 16049, 'warmup_ms' => 7951, 'chunk_ms' => null, 'glb_ms' => 2250, 'tex_ms' => 600_000,
    ]))->assertNoContent();

    // MySQL stores a JSON object with its keys in its own order; SQLite keeps ours.
    expect(Arr::sortRecursive(GameVisit::query()->sole()->data))->toBe(['glb_ms' => 2300, 'load_ms' => 16000, 'tex_ms' => 600000, 'warmup_ms' => 8000]);
});

it('закръгля и числата, пратени като дроби или низове', function () {
    $this->postJson(route('game.visit.store'), guestStartPayload(['load_ms' => 1234.5, 'warmup_ms' => '950']))->assertNoContent();

    expect(GameVisit::query()->sole()->data)->toBe(['load_ms' => 1200, 'warmup_ms' => 1000]);
});

it('гост-старт без числа остава без data', function (?array $data) {
    $payload = ['kind' => 'start', 'track' => 'monza', 'device' => 'mobile'];
    if ($data !== null) {
        $payload['data'] = $data;
    }

    $this->postJson(route('game.visit.store'), $payload)->assertNoContent();

    expect(GameVisit::query()->sole()->data)->toBeNull();
})->with([
    'без data' => [null],
    'празно' => [[]],
    'само null' => [['load_ms' => null, 'warmup_ms' => null, 'chunk_ms' => null, 'glb_ms' => null, 'tex_ms' => null]],
]);

it('отказва числа извън обхвата и непознати ключове', function (array $data, string $error) {
    $this->postJson(route('game.visit.store'), guestStartPayload($data))
        ->assertUnprocessable()
        ->assertJsonValidationErrors($error);

    expect(GameVisit::query()->count())->toBe(0);
})->with([
    'отрицателно време' => [['load_ms' => -100], 'data.load_ms'],
    'над 10 минути' => [['load_ms' => 600_001], 'data.load_ms'],
    'кадър над 10 s' => [['long_frame_ms' => 10_001], 'data.long_frame_ms'],
    'над 50 смени' => [['stage_changes' => 51], 'data.stage_changes'],
    'над 2000 програми' => [['programs' => 2001], 'data.programs'],
    'не число' => [['load_ms' => 'бързо'], 'data.load_ms'],
    'булево' => [['glb_ms' => true], 'data.glb_ms'],
    'непознат ключ' => [['load_ms' => 1000, 'user_agent' => 'Mozilla/5.0'], 'data'],
    'изход на клип в старт' => [['outcome' => 'shared'], 'data'],
]);

it('не приема data за вид, който не я носи', function (string $kind) {
    $payload = ['kind' => $kind, 'device' => 'mobile', 'data' => ['load_ms' => 1000]];
    if ($kind !== GameVisit::KIND_VIEW) {
        $payload['track'] = 'monza';
    }

    $this->postJson(route('game.visit.store'), $payload)
        ->assertUnprocessable()
        ->assertJsonValidationErrors('data');
})->with(['view', 'sector1', 'lap', 'share', 'abandon', 'replay', 'photo', 'story']);

it('първата минута попълва последния старт на госта за пистата с числа за зареждане и никога не брои нов опит', function () {
    $this->postJson(route('game.visit.store'), guestStartPayload(['load_ms' => 9000]))->assertNoContent();
    $this->postJson(route('game.visit.store'), guestStartPayload(['load_ms' => 4000], 'spa'))->assertNoContent();

    $this->postJson(route('game.visit.store'), guestStartPayload(['programs' => 143, 'long_frame_ms' => 123, 'stage_changes' => 2]))
        ->assertNoContent();

    $starts = GameVisit::query()->orderBy('id')->get();

    expect($starts)->toHaveCount(2)
        ->and($starts[0]->data)->toBe(['load_ms' => 9000, 'programs' => 143, 'long_frame_ms' => 120, 'stage_changes' => 2])
        ->and($starts[1]->data)->toBe(['load_ms' => 4000]);
});

it('рестарт в първата минута не премества числата от първата минута към ред без числа за зареждане', function () {
    $this->postJson(route('game.visit.store'), guestStartPayload(['load_ms' => 9000]))->assertNoContent();
    $this->postJson(route('game.visit.store'), guestStartPayload([]))->assertNoContent();
    $this->postJson(route('game.visit.store'), guestStartPayload([]))->assertNoContent();

    $this->postJson(route('game.visit.store'), guestStartPayload(['programs' => 143, 'long_frame_ms' => 123, 'stage_changes' => 2]))
        ->assertNoContent();

    $starts = GameVisit::query()->orderBy('id')->get();

    expect($starts)->toHaveCount(3)
        ->and($starts[0]->data)->toBe(['load_ms' => 9000, 'programs' => 143, 'long_frame_ms' => 120, 'stage_changes' => 2])
        ->and($starts[1]->data)->toBeNull()
        ->and($starts[2]->data)->toBeNull();
});

it('без старт с числа за зареждане първата минута пада на последния старт', function () {
    $this->postJson(route('game.visit.store'), guestStartPayload([]))->assertNoContent();
    $this->postJson(route('game.visit.store'), guestStartPayload([]))->assertNoContent();

    $this->postJson(route('game.visit.store'), guestStartPayload(['programs' => 143, 'long_frame_ms' => 123, 'stage_changes' => 2]))
        ->assertNoContent();

    $starts = GameVisit::query()->orderBy('id')->get();

    expect($starts[0]->data)->toBeNull()
        ->and($starts[1]->data)->toBe(['programs' => 143, 'long_frame_ms' => 120, 'stage_changes' => 2]);
});

it('първата минута не презаписва вече попълнени числа и допълва само празните', function () {
    $this->postJson(route('game.visit.store'), guestStartPayload(['load_ms' => 9000]))->assertNoContent();
    $this->postJson(route('game.visit.store'), guestStartPayload(['programs' => 143, 'long_frame_ms' => null, 'stage_changes' => null]))->assertNoContent();
    $this->postJson(route('game.visit.store'), guestStartPayload(['programs' => 500, 'long_frame_ms' => 40, 'stage_changes' => 1]))->assertNoContent();

    expect(GameVisit::query()->sole()->data)->toBe(['load_ms' => 9000, 'programs' => 143, 'long_frame_ms' => 40, 'stage_changes' => 1]);
});

it('първата минута без старт днес не пише нищо', function () {
    $iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari';
    $todaysKey = app(GameVisitRecorder::class)->visitorKey(Request::create('/game/visit', 'POST', server: [
        'HTTP_USER_AGENT' => $iphone, 'REMOTE_ADDR' => '127.0.0.1',
    ]));
    // Another visitor's start today, and this visitor's own start a minute
    // before Sofia midnight (stored in UTC, like every created_at).
    GameVisit::factory()->start()->create(['data' => ['load_ms' => 5000]]);
    GameVisit::factory()->start()->create([
        'visitor_key' => $todaysKey,
        'created_at' => now('Europe/Sofia')->startOfDay()->subMinute()->utc(),
    ]);
    $before = GameVisit::query()->orderBy('id')->get()->map->only(['id', 'kind', 'data'])->all();

    $this->withHeader('User-Agent', $iphone)
        ->postJson(route('game.visit.store'), guestStartPayload(['programs' => 12, 'long_frame_ms' => 50, 'stage_changes' => 0]))
        ->assertNoContent();
    $this->withHeader('User-Agent', $iphone)
        ->postJson(route('game.visit.store'), guestStartPayload(['programs' => null, 'long_frame_ms' => null, 'stage_changes' => null]))
        ->assertNoContent();

    expect(GameVisit::query()->orderBy('id')->get()->map->only(['id', 'kind', 'data'])->all())->toBe($before);

    // The same post finds the start once it is today's.
    GameVisit::query()->where('visitor_key', $todaysKey)->update(['created_at' => now()]);
    $this->withHeader('User-Agent', $iphone)
        ->postJson(route('game.visit.store'), guestStartPayload(['programs' => 12, 'long_frame_ms' => 50, 'stage_changes' => 0]))
        ->assertNoContent();

    expect(GameVisit::query()->where('visitor_key', $todaysKey)->sole()->data)->toBe(['programs' => 12, 'long_frame_ms' => 50, 'stage_changes' => 0]);
});

it('първата минута на регистриран не минава през посещенията', function () {
    $this->actingAs(User::factory()->create())
        ->postJson(route('game.visit.store'), guestStartPayload(['programs' => 12, 'long_frame_ms' => 50, 'stage_changes' => 0]))
        ->assertForbidden();

    expect(GameVisit::query()->count())->toBe(0);
});

it('добавя колоната data като JSON, която може да е празна', function () {
    $column = collect(Schema::getColumns('game_visits'))->firstWhere('name', 'data');

    expect(Schema::hasColumn('game_visits', 'data'))->toBeTrue()
        ->and($column)->not->toBeNull()
        ->and($column['nullable'])->toBeTrue();
    expect(GameVisit::factory()->create()->fresh()->data)->toBeNull();
});

it('показва повторенията, споделянията и клиповете за 7 дни в админа, без админа и без старото', function () {
    $this->actingAs(User::factory()->create(['is_admin' => true]));

    GameVisit::factory()->count(3)->create(['kind' => 'replay', 'track_slug' => 'monza']);
    GameVisit::factory()->create(['kind' => 'replay', 'track_slug' => 'monza', 'created_at' => now()->subDays(8)]);
    GameVisit::factory()->count(2)->create(['kind' => 'share', 'track_slug' => 'spa']);
    GameVisit::factory()->create(['kind' => 'story', 'track_slug' => 'spa']);
    GameVisit::factory()->create(['kind' => 'photo', 'track_slug' => 'spa']);
    GameVisit::factory()->count(2)->create(['kind' => 'abandon', 'track_slug' => 'monza']);
    GameVisit::factory()->create(['kind' => 'clip', 'track_slug' => 'monza', 'data' => ['outcome' => 'shared']]);
    GameVisit::factory()->count(2)->create(['kind' => 'clip', 'track_slug' => 'monza', 'data' => ['outcome' => 'downloaded']]);
    GameVisit::factory()->create(['kind' => 'clip', 'track_slug' => 'monza', 'data' => ['outcome' => 'failed'], 'created_at' => now()->subDays(6)->startOfDay()->addHour()]);

    $widget = Livewire::test(GameVisitsOverview::class)->assertOk();
    $method = new ReflectionMethod(GameVisitsOverview::class, 'getStats');
    $stats = collect($method->invoke($widget->instance()))->keyBy(fn ($stat): string => $stat->getLabel());

    expect($stats['7 дни: повторения и споделяне']->getValue())
        ->toBe('повторения 3 · споделяния 2 · Story 1 · клипове 4 · снимки 1')
        ->and($stats['7 дни: повторения и споделяне']->getDescription())
        ->toBe('Клипове: споделени 1, изтеглени 2, неуспешни 1. Затворили страницата, докато играта зарежда: 2. Гости и регистрирани; без админа.')
        ->and($stats['7 дни: повторения и споделяне']->getColor())->toBe('success');
});

it('новата статистика е сива, докато няма нищо за броене', function () {
    $this->actingAs(User::factory()->create(['is_admin' => true]));

    $widget = Livewire::test(GameVisitsOverview::class)->assertOk();
    $method = new ReflectionMethod(GameVisitsOverview::class, 'getStats');
    $stat = collect($method->invoke($widget->instance()))->first(fn ($stat): bool => $stat->getLabel() === '7 дни: повторения и споделяне');

    expect($stat->getValue())->toBe('повторения 0 · споделяния 0 · Story 0 · клипове 0 · снимки 0')
        ->and($stat->getColor())->toBe('gray');
});
