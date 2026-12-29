<?php

declare(strict_types=1);

use App\Models\GameFailure;
use App\Models\GameSession;
use App\Models\GameVisit;
use App\Models\User;
use App\Services\Game\GameFailureRecorder;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Routing\Middleware\ThrottleRequests;
use Illuminate\Support\Arr;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;

beforeEach(function () {
    config(['features.game' => true]);
});

/** @return array<string, mixed> */
function failurePayload(array $overrides = []): array
{
    return [
        'stage' => 'launch',
        'reason' => 'context_lost',
        'recovery' => 'rebuilt',
        'device' => 'mobile',
        'track' => 'monza',
        'mode' => 'race',
        'attempt' => 1,
        'elapsed_ms' => 9600,
        'detail' => 'webglcontextlost',
        'context' => [
            'viewport_width' => 411, 'viewport_height' => 833, 'pixel_ratio' => 2.625,
            'browser' => 'brave', 'os' => 'android', 'graphics' => 'auto', 'render_tier' => 'phone',
            'low_power' => true, 'webgl2' => true, 'max_textures' => 13, 'gpu_family' => 'powervr',
            'orientation' => 'portrait', 'fullscreen' => false, 'visible' => true,
            'canvas_width' => 1079, 'canvas_height' => 2187,
        ],
        ...$overrides,
    ];
}

it('записва срива на гост с дневен хеш и без личен идентификатор', function () {
    $this->withServerVariables(['REMOTE_ADDR' => '10.0.1.7'])
        ->withHeader('User-Agent', 'Mozilla/5.0 (Linux; Android 10; K) Chrome/153.0.0.0 Mobile Safari/537.36')
        ->postJson(route('game.failure.store'), failurePayload())
        ->assertNoContent();

    $failure = GameFailure::query()->sole();

    expect($failure->stage)->toBe('launch')
        ->and($failure->reason)->toBe('context_lost')
        ->and($failure->recovery)->toBe('rebuilt')
        ->and($failure->device)->toBe('mobile')
        ->and($failure->mode)->toBe('race')
        ->and($failure->track_slug)->toBe('monza')
        ->and($failure->detail)->toBe('webglcontextlost')
        ->and($failure->attempt)->toBe(1)
        ->and($failure->elapsed_ms)->toBe(9600)
        ->and($failure->user_id)->toBeNull()
        ->and($failure->game_session_id)->toBeNull()
        ->and($failure->visitor_key)->toHaveLength(64)
        ->and($failure->visitor_key)->not->toContain('10.0.1.7')
        ->and($failure->context['gpu_family'])->toBe('powervr')
        ->and($failure->context['max_textures'])->toBe(13)
        ->and($failure->context['pixel_ratio'])->toBe(2.625)
        ->and($failure->context['webgl2'])->toBeTrue()
        ->and($failure->context['fullscreen'])->toBeFalse();

    // The user agent reaches only the daily hash, never the row.
    expect(json_encode($failure->getAttributes()))->not->toContain('Android 10');
});

it('приема минималния сигнал преди пистата и изписва типовете в контекста', function () {
    $this->postJson(route('game.failure.store'), [
        'stage' => 'load',
        'reason' => 'chunk_load_failed',
        'recovery' => 'reload_offered',
        'device' => 'desktop',
        'context' => ['viewport_width' => '1280', 'webgl2' => '1', 'visible' => 0, 'pixel_ratio' => '1.25', 'gpu_family' => null],
    ])->assertNoContent();

    $failure = GameFailure::query()->sole();

    expect($failure->track_slug)->toBeNull()
        ->and($failure->mode)->toBeNull()
        ->and($failure->attempt)->toBe(1)
        ->and($failure->elapsed_ms)->toBeNull()
        // MySQL stores a JSON object with its keys in its own order; SQLite keeps ours.
        ->and(Arr::sortRecursive($failure->context))->toBe(['pixel_ratio' => 1.25, 'viewport_width' => 1280, 'visible' => false, 'webgl2' => true]);
});

it('приема резервния болид като сигнал без панел и без действие', function () {
    // Index.vue reportCarModelFallback: padok-car.glb did not load, validate or
    // build, and the procedural stand-in drives instead (nothing else reports it).
    $this->postJson(route('game.failure.store'), failurePayload([
        'stage' => 'load',
        'reason' => 'car_model_fallback',
        'recovery' => 'none',
        'mode' => 'solo',
        'detail' => 'glb_build',
    ]))->assertNoContent();

    $failure = GameFailure::query()->sole();

    expect($failure->reason)->toBe('car_model_fallback')
        ->and($failure->stage)->toBe('load')
        ->and($failure->recovery)->toBe('none')
        ->and($failure->detail)->toBe('glb_build')
        ->and(GameFailure::REASON_LABELS['car_model_fallback'])->toContain('padok-car.glb');
});

it('отхвърля свободен текст и непознати ключове', function (array $overrides, string $field) {
    $this->postJson(route('game.failure.store'), failurePayload($overrides))
        ->assertUnprocessable()
        ->assertJsonValidationErrors($field);

    expect(GameFailure::query()->count())->toBe(0);
})->with([
    'raw three.js message as reason' => [['reason' => 'Error creating WebGL context.'], 'reason'],
    'unknown stage' => [['stage' => 'menu'], 'stage'],
    'unknown recovery' => [['recovery' => 'reloaded'], 'recovery'],
    'missing device' => [['device' => null], 'device'],
    'unknown track' => [['track' => 'nordschleife'], 'track'],
    'free text detail' => [['detail' => 'Web page caused context loss and was blocked'], 'detail'],
    'detail too long' => [['detail' => str_repeat('a', 65)], 'detail'],
    'attempt out of range' => [['attempt' => 51], 'attempt'],
    'elapsed out of range' => [['elapsed_ms' => 14400001], 'elapsed_ms'],
    'session id not a uuid' => [['session_client_id' => '44'], 'session_client_id'],
    'raw user agent in context' => [['context' => ['user_agent' => 'Mozilla/5.0']], 'context'],
    'raw gpu renderer in context' => [['context' => ['gpu_renderer' => 'PowerVR D-Series DXT-48-1536']], 'context'],
    'gpu family as free text' => [['context' => ['gpu_family' => 'PowerVR DXT']], 'context.gpu_family'],
    'unknown browser' => [['context' => ['browser' => 'samsung']], 'context.browser'],
    'render tier letter instead of name' => [['context' => ['render_tier' => 'R']], 'context.render_tier'],
    'max textures out of range' => [['context' => ['max_textures' => 300]], 'context.max_textures'],
    'long decimal pixel ratio' => [['context' => ['pixel_ratio' => '2.62500001']], 'context.pixel_ratio'],
    'negative rebuild time' => [['context' => ['rebuild_ms' => -1]], 'context.rebuild_ms'],
    'rebuild time over two minutes' => [['context' => ['rebuild_ms' => 120001]], 'context.rebuild_ms'],
    'fractional rebuild time' => [['context' => ['rebuild_ms' => 1.5]], 'context.rebuild_ms'],
    'rebuild time as text' => [['context' => ['rebuild_ms' => 'abc']], 'context.rebuild_ms'],
]);

it('приема колко е траело възстановяването на графиката и го пази като цяло число', function (int|string $sent, int $stored) {
    // W5.4: the page's second report after a lost context, once the race is armed again.
    $this->postJson(route('game.failure.store'), failurePayload([
        'context' => [...failurePayload()['context'], 'rebuild_ms' => $sent],
    ]))->assertNoContent();

    expect(GameFailure::query()->sole()->context['rebuild_ms'])->toBe($stored);
})->with([
    'instant' => [0, 0],
    'the two-minute ceiling' => [120000, 120000],
    'a numeric string' => ['3480', 3480],
]);

it('не записва админа и ботовете, но им отговаря с 204', function () {
    $this->actingAs(User::factory()->create(['is_admin' => true]))
        ->postJson(route('game.failure.store'), failurePayload())
        ->assertNoContent();
    auth()->logout();

    $this->withHeader('User-Agent', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')
        ->postJson(route('game.failure.store'), failurePayload())
        ->assertNoContent();
    $this->withHeader('User-Agent', 'Mozilla/5.0 HeadlessChrome/153.0.0.0')
        ->postJson(route('game.failure.store'), failurePayload())
        ->assertNoContent();

    expect(GameFailure::query()->count())->toBe(0);
});

it('записва срива на админа, докато играта е заключена и само той я кара', function () {
    config(['features.game' => false, 'features.game_opens_at' => '2027-01-11T10:30']);
    $admin = User::factory()->create(['is_admin' => true]);

    $this->actingAs($admin)->postJson(route('game.failure.store'), failurePayload())->assertNoContent();

    expect(GameFailure::query()->sole())
        ->user_id->toBe($admin->id)
        ->stage->toBe('launch')
        ->context->toMatchArray(['gpu_family' => 'powervr']);

    // The filter of bots stays: a robot browser says nothing about a phone.
    $this->withHeader('User-Agent', 'Mozilla/5.0 HeadlessChrome/153.0.0.0')
        ->postJson(route('game.failure.store'), failurePayload())
        ->assertNoContent();

    expect(GameFailure::query()->count())->toBe(1);
});

it('спира на дневния таван за един посетител и започва отначало на следващия софийски ден', function () {
    // The throttle (20/min) sits in front of the cap; here we test the cap itself.
    $this->withoutMiddleware(ThrottleRequests::class);
    $headers = ['User-Agent' => 'Mozilla/5.0 Chrome/153'];
    foreach (range(1, GameFailureRecorder::DAILY_CAP + 1) as $i) {
        $this->withServerVariables(['REMOTE_ADDR' => '10.0.1.9'])->withHeaders($headers)
            ->postJson(route('game.failure.store'), failurePayload())
            ->assertNoContent();
    }

    expect(GameFailure::query()->count())->toBe(50);

    $this->travel(1)->days();
    $this->withServerVariables(['REMOTE_ADDR' => '10.0.1.9'])->withHeaders($headers)
        ->postJson(route('game.failure.store'), failurePayload())
        ->assertNoContent();

    expect(GameFailure::query()->count())->toBe(51);
});

it('ограничава сигналите до 20 в минута в собствена кофа', function () {
    foreach (range(1, 20) as $i) {
        $this->postJson(route('game.failure.store'), failurePayload())->assertNoContent();
    }

    $this->postJson(route('game.failure.store'), failurePayload())->assertTooManyRequests();

    // A failing client must not exhaust the other game buckets.
    $this->postJson(route('game.visit.store'), ['kind' => 'view', 'device' => 'mobile'])->assertNoContent();
    expect(GameVisit::query()->count())->toBe(1);
});

it('свързва срива само със собственото каране на влезлия потребител', function () {
    $player = User::factory()->create();
    $own = GameSession::factory()->tracked()->race()->create(['user_id' => $player->id]);
    $foreign = GameSession::factory()->tracked()->create();

    $this->actingAs($player)
        ->postJson(route('game.failure.store'), failurePayload(['session_client_id' => $own->client_id]))
        ->assertNoContent();
    $this->actingAs($player)
        ->postJson(route('game.failure.store'), failurePayload(['session_client_id' => $foreign->client_id]))
        ->assertNoContent();
    $this->actingAs($player)
        ->postJson(route('game.failure.store'), failurePayload(['session_client_id' => (string) Str::uuid()]))
        ->assertNoContent();

    expect(GameFailure::query()->orderBy('id')->pluck('game_session_id')->all())->toBe([$own->id, null, null])
        ->and(GameFailure::query()->pluck('user_id')->unique()->all())->toBe([$player->id]);
});

it('не свързва сигнал на гост, дори с истински client_id', function () {
    $session = GameSession::factory()->tracked()->create();

    $this->postJson(route('game.failure.store'), failurePayload(['session_client_id' => $session->client_id]))
        ->assertNoContent();

    expect(GameFailure::query()->sole()->game_session_id)->toBeNull();
});

it('не свързва срив отпреди „Карай" с предишното, вече свършило каране', function (string $stage, bool $linked) {
    $player = User::factory()->create();
    $previous = GameSession::factory()->tracked()->create(['user_id' => $player->id]);

    $this->actingAs($player)
        ->postJson(route('game.failure.store'), failurePayload(['stage' => $stage, 'session_client_id' => $previous->client_id]))
        ->assertNoContent();

    expect(GameFailure::query()->sole()->game_session_id)->toBe($linked ? $previous->id : null)
        ->and(GameFailure::query()->sole()->user_id)->toBe($player->id);
})->with([
    'load' => ['load', false],
    'probe' => ['probe', false],
    'create' => ['create', false],
    'warmup' => ['warmup', false],
    'prestart' => ['prestart', false],
    'launch' => ['launch', true],
    'driving' => ['driving', true],
    'finished' => ['finished', true],
]);

it('пази кодовете в detail, но не пази текст и идентификатори на хардуера', function (string $detail, string $stored) {
    $this->postJson(route('game.failure.store'), failurePayload(['detail' => $detail]))->assertNoContent();

    expect(GameFailure::query()->sole()->detail)->toBe($stored);
})->with([
    'probe status' => ['probe:create_failed', 'probe:create_failed'],
    'http status' => ['http_404', 'http_404'],
    'load timeout' => ['load_timeout', 'load_timeout'],
    'gl error enum' => ['gl_error:1285', 'gl_error:1285'],
    'historic lost-context code' => ['webgl_context_lost', 'webgl_context_lost'],
    'blink pci ids' => ['ctx:0x8086', GameFailure::REDACTED_DETAIL],
    'long digit run' => ['build_1234567', GameFailure::REDACTED_DETAIL],
    'adreno renderer' => ['adreno_tm_740', GameFailure::REDACTED_DETAIL],
    'mali renderer' => ['mali-g715', GameFailure::REDACTED_DETAIL],
    'angle renderer' => ['angle_qualcomm', GameFailure::REDACTED_DETAIL],
    'three.js message' => ['error_creating_webgl_context', GameFailure::REDACTED_DETAIL],
    'blink status message' => ['could_not_create_a_webgl_context_vendor_0x8086_device_0x1234_sa', GameFailure::REDACTED_DETAIL],
]);

it('брои играчите от вградения браузър на Telegram, но не и бота му', function () {
    $telegramAndroid = 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.135 Mobile Safari/537.36 Telegram-Android/11.9.0 (Samsung SM-A155M; Android 14; SDK 34; AVERAGE)';

    $this->withHeader('User-Agent', $telegramAndroid)
        ->postJson(route('game.failure.store'), failurePayload())
        ->assertNoContent();
    $this->withHeader('User-Agent', $telegramAndroid)
        ->postJson(route('game.visit.store'), ['kind' => 'view', 'device' => 'mobile'])
        ->assertNoContent();

    $this->withHeader('User-Agent', 'TelegramBot (like TwitterBot)')
        ->postJson(route('game.failure.store'), failurePayload())
        ->assertNoContent();
    $this->withHeader('User-Agent', 'TelegramBot (like TwitterBot)')
        ->postJson(route('game.visit.store'), ['kind' => 'view', 'device' => 'mobile'])
        ->assertNoContent();

    expect(GameFailure::query()->count())->toBe(1)
        ->and(GameVisit::query()->count())->toBe(1);
});

it('спира на общия дневен таван за целия сайт, логва веднъж и започва отначало в полунощ', function () {
    Log::spy();
    $counter = 'game-failures:'.now('Europe/Sofia')->toDateString();
    RateLimiter::increment($counter, now('Europe/Sofia')->endOfDay(), GameFailureRecorder::GLOBAL_DAILY_CAP - 1);

    // Different visitors each time: the per-visitor cap is not what stops them.
    foreach (['10.0.3.1', '10.0.3.2', '10.0.3.3'] as $ip) {
        $this->withServerVariables(['REMOTE_ADDR' => $ip])
            ->postJson(route('game.failure.store'), failurePayload())
            ->assertNoContent();
    }

    expect(GameFailure::query()->count())->toBe(1);
    Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool => str_contains($message, (string) GameFailureRecorder::GLOBAL_DAILY_CAP));

    $this->travelTo(now('Europe/Sofia')->addDay()->setTime(0, 5));
    $this->withServerVariables(['REMOTE_ADDR' => '10.0.3.4'])
        ->postJson(route('game.failure.store'), failurePayload())
        ->assertNoContent();

    expect(GameFailure::query()->count())->toBe(2);
});

it('връща 204 и логва, когато записът в базата гърми', function () {
    Log::spy();
    GameFailure::creating(fn () => throw new RuntimeException('database is gone'));

    $this->postJson(route('game.failure.store'), failurePayload())->assertNoContent();

    Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool => str_contains($message, 'database is gone'));
    expect(GameFailure::query()->count())->toBe(0);
});

it('връща 404 при изключена игра', function () {
    config(['features.game' => false]);

    $this->postJson(route('game.failure.store'), failurePayload())->assertNotFound();
});

it('изтрива сривовете след 90 дни и е в дневния model:prune', function () {
    GameFailure::factory()->create(['created_at' => now()->subDays(91)]);
    $kept = GameFailure::factory()->create(['created_at' => now()->subDays(89)]);

    $this->artisan('model:prune', ['--model' => [GameFailure::class]])->assertSuccessful();

    expect(GameFailure::query()->pluck('id')->all())->toBe([$kept->id]);

    $scheduled = collect(app(Schedule::class)->events())
        ->filter(fn ($event): bool => str_contains((string) $event->command, 'model:prune')
            && str_contains(str_replace('\\\\', '\\', (string) $event->command), GameFailure::class));
    expect($scheduled)->toHaveCount(1);
});

it('държи етикетите и списъците в синхрон, а нивата — с renderTier.js', function () {
    expect(array_keys(GameFailure::STAGE_LABELS))->toBe(GameFailure::STAGES)
        ->and(array_keys(GameFailure::REASON_LABELS))->toBe(GameFailure::REASONS)
        ->and(array_keys(GameFailure::RECOVERY_LABELS))->toBe(GameFailure::RECOVERIES)
        ->and(array_keys(GameFailure::GPU_FAMILY_LABELS))->toBe(GameFailure::GPU_FAMILIES);

    // The client sends renderTier.js's human names; a rename there would 422 every beacon.
    // The server side ships together with this client file; name it when it is missing.
    expect(file_exists(resource_path('js/game/renderTier.js')))->toBeTrue('resources/js/game/renderTier.js is missing');
    $source = (string) file_get_contents(resource_path('js/game/renderTier.js'));
    preg_match('/RENDER_TIERS\s*=\s*Object\.freeze\(\{(.*?)\}\)/s', $source, $block);
    preg_match_all("/[A-Z]:\s*'([a-z]+)'/", $block[1] ?? '', $names);

    expect($names[1])->not->toBeEmpty()
        ->and(array_keys(GameSession::RENDER_TIER_LABELS))->toEqualCanonicalizing($names[1]);
});

it('държи списъците на сървъра в синхрон с клиента на сигнала', function () {
    // One value the server does not know rejects the whole beacon (and, for
    // stage/recovery, a whole session-events batch), so the lists must match.
    $jsList = function (string $file, string $name): array {
        // The server side ships together with these client files; name the one that is missing.
        expect(file_exists(resource_path("js/game/{$file}")))->toBeTrue("resources/js/game/{$file} is missing");
        $source = (string) file_get_contents(resource_path("js/game/{$file}"));
        preg_match('/const '.$name.'\s*=\s*(?:Object\.freeze\()?\[(.*?)\]/s', $source, $block);
        preg_match_all("/'([a-z0-9_]+)'/", $block[1] ?? '', $values);

        return $values[1];
    };

    expect($jsList('failureCopy.js', 'STAGES'))->toBe(GameFailure::STAGES)
        ->and($jsList('failureCopy.js', 'REASONS'))->toBe(GameFailure::REASONS)
        ->and($jsList('failureCopy.js', 'RECOVERIES'))->toBe(GameFailure::RECOVERIES)
        ->and($jsList('failureCopy.js', 'GPU_FAMILIES'))->toBe(GameFailure::GPU_FAMILIES)
        ->and($jsList('failureBeacon.js', 'BROWSERS'))->toBe(array_keys(GameSession::BROWSER_LABELS))
        ->and($jsList('failureBeacon.js', 'SYSTEMS'))->toBe(array_keys(GameSession::OS_LABELS))
        ->and($jsList('failureBeacon.js', 'RENDER_TIERS'))->toBe(array_keys(GameSession::RENDER_TIER_LABELS));
});
