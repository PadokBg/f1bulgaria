<?php

declare(strict_types=1);

use App\Filament\Resources\GameSessions\GameSessionPresentation;
use App\Models\GameFailure;
use App\Models\GameSession;
use App\Models\User;
use Illuminate\Support\Arr;
use Illuminate\Support\Str;

beforeEach(function () {
    config(['features.game' => true]);
});

/** @return array{sequence: int, type: string, active_ms: int, data: array<string, mixed>} */
function failureContextEvent(int $sequence, string $type, array $data = []): array
{
    return ['sequence' => $sequence, 'type' => $type, 'active_ms' => $sequence * 1000, 'data' => $data];
}

it('приема контекста на срива в error събитие и пази типовете', function () {
    $session = GameSession::factory()->tracked()->mobile()->race()->create();

    $this->actingAs($session->user)->postJson(route('game.session.events', $session), ['events' => [
        failureContextEvent(1, 'error', [
            'error_code' => 'webgl_context_lost', 'stage' => 'launch', 'recovery' => 'rebuilt', 'detail' => 'webglcontextlost',
            'orientation' => 'portrait', 'fullscreen' => 1, 'visible' => '0', 'canvas_width' => '1079', 'canvas_height' => 2187,
        ]),
    ]])->assertNoContent();

    $data = $session->events()->sole()->data;

    expect($session->fresh()->status)->toBe('error')
        ->and($data['stage'])->toBe('launch')
        ->and($data['recovery'])->toBe('rebuilt')
        ->and($data['orientation'])->toBe('portrait')
        ->and($data['fullscreen'])->toBeTrue()
        ->and($data['visible'])->toBeFalse()
        ->and($data['canvas_width'])->toBe(1079)
        ->and($data['canvas_height'])->toBe(2187);
});

it('оставя error_code регулярен израз, за да не спре партидата на нов код', function () {
    $session = GameSession::factory()->tracked()->create();

    $this->actingAs($session->user)->postJson(route('game.session.events', $session), ['events' => [
        failureContextEvent(1, 'error', ['error_code' => 'brand_new_code:v2']),
    ]])->assertNoContent();

    expect($session->events()->sole()->data['error_code'])->toBe('brand_new_code:v2');
});

it('отхвърля непознати стойности и ключове в събитията', function (array $data, string $field) {
    $session = GameSession::factory()->tracked()->create();

    $this->actingAs($session->user)
        ->postJson(route('game.session.events', $session), ['events' => [failureContextEvent(1, 'error', $data)]])
        ->assertUnprocessable()
        ->assertJsonValidationErrors($field);

    expect($session->events()->count())->toBe(0);
})->with([
    'unknown stage' => [['stage' => 'menu'], 'events.0.data.stage'],
    'unknown recovery' => [['recovery' => 'reloaded'], 'events.0.data.recovery'],
    'free text detail' => [['detail' => 'Error creating WebGL context.'], 'events.0.data.detail'],
    'unknown orientation' => [['orientation' => 'portrait-primary'], 'events.0.data.orientation'],
    'canvas out of range' => [['canvas_width' => 20000], 'events.0.data.canvas_width'],
    'raw user agent' => [['user_agent' => 'Mozilla/5.0'], 'events.0.data'],
]);

it('приема Brave, нивото на рендериране и семейството на GPU при старта на каране', function () {
    $payload = [
        'client_id' => (string) Str::uuid(), 'track' => 'monza', 'device' => 'mobile', 'mode' => 'solo',
        'context' => ['browser' => 'brave', 'os' => 'android', 'render_tier' => 'rescue', 'max_textures' => 13, 'gpu_family' => 'masked'],
    ];

    $id = $this->actingAs(User::factory()->create())
        ->postJson(route('game.session.store'), $payload)
        ->assertCreated()
        ->json('id');

    expect(GameSession::find($id)->context)->toMatchArray([
        'browser' => 'brave', 'render_tier' => 'rescue', 'max_textures' => 13, 'gpu_family' => 'masked',
    ]);
});

it('отхвърля непознат контекст при старта на каране', function (array $context, string $field) {
    $this->actingAs(User::factory()->create())
        ->postJson(route('game.session.store'), [
            'client_id' => (string) Str::uuid(), 'track' => 'monza', 'device' => 'desktop', 'mode' => 'solo', 'context' => $context,
        ])
        ->assertUnprocessable()
        ->assertJsonValidationErrors($field);

    expect(GameSession::query()->count())->toBe(0);
})->with([
    'gpu renderer string' => [['gpu_family' => 'ANGLE (Intel, Intel(R) UHD Graphics)'], 'context.gpu_family'],
    'max textures out of range' => [['max_textures' => 257], 'context.max_textures'],
    'render tier letter' => [['render_tier' => 'U'], 'context.render_tier'],
    'browser version' => [['browser' => 'chrome 153'], 'context.browser'],
    'unknown key' => [['gpu_renderer' => 'Adreno 740'], 'context'],
]);

it('приема null за непознати GPU стойности при старта и не ги пази', function () {
    $id = $this->actingAs(User::factory()->create())
        ->postJson(route('game.session.store'), [
            'client_id' => (string) Str::uuid(), 'track' => 'monza', 'device' => 'mobile', 'mode' => 'solo',
            'context' => ['browser' => 'chrome', 'render_tier' => null, 'max_textures' => null, 'gpu_family' => null],
        ])
        ->assertCreated()
        ->json('id');

    // in_app is the server's own reading of the user agent (InAppBrowser).
    // MySQL stores a JSON object with its keys in its own order; SQLite keeps ours.
    expect(Arr::sortRecursive(GameSession::find($id)->context))->toBe(['browser' => 'chrome', 'in_app' => 'none']);
});

it('скрива текст и идентификатори на хардуера в detail и error_code, без да спира партидата', function () {
    $session = GameSession::factory()->tracked()->create();

    $this->actingAs($session->user)->postJson(route('game.session.events', $session), ['events' => [
        failureContextEvent(1, 'heartbeat', ['detail' => 'probe:blocked', 'error_code' => 'webgl_context_lost']),
        failureContextEvent(2, 'error', ['detail' => 'mali_g715_mc7', 'error_code' => 'error_creating_webgl_context']),
    ]])->assertNoContent();

    $events = $session->events()->orderBy('sequence')->get();

    expect($events[0]->data)->toMatchArray(['detail' => 'probe:blocked', 'error_code' => 'webgl_context_lost'])
        ->and($events[1]->data)->toMatchArray(['detail' => GameFailure::REDACTED_DETAIL, 'error_code' => GameFailure::REDACTED_DETAIL]);
});

it('показва браузъра и системата в админа с етикетите от модела', function () {
    $session = GameSession::factory()->tracked()->create([
        'context' => ['browser' => 'brave', 'os' => 'other', 'graphics' => 'low', 'render_tier' => 'rescue', 'gpu_family' => 'masked'],
    ]);

    $values = collect(GameSessionPresentation::context($session))->pluck('value', 'label')->all();

    expect($values)->toMatchArray([
        'Браузър' => 'Brave',
        'Операционна система' => GameSession::OS_LABELS['other'],
        'Избрана графика' => 'Ниско',
        'Ниво на рендериране' => GameSession::RENDER_TIER_LABELS['rescue'],
        'Графичен процесор' => GameFailure::GPU_FAMILY_LABELS['masked'],
    ]);
});
