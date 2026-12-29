<?php

declare(strict_types=1);

use App\Filament\Resources\GameSessions\GameSessionPresentation;
use App\Models\GameSession;
use App\Models\User;
use Illuminate\Support\Arr;
use Illuminate\Support\Str;

/*
 * The FEATURE_GAME_VISUALS_V2 rollout is judged on phone telemetry
 * (ultra-plan §7): which sessions ran V2, at which render tier, and how often
 * the 30 Hz cadence lock was released. Without these the soak has no A/B.
 */

beforeEach(function () {
    config(['features.game' => true]);
});

/** @return array<string, mixed> */
function visualsV2SessionPayload(array $context): array
{
    return ['client_id' => (string) Str::uuid(), 'track' => 'monza', 'device' => 'mobile', 'mode' => 'solo', 'context' => $context];
}

it('пази дали играта е вървяла с Графика V2 и на какво ниво при старта на каране', function (bool $visualsV2) {
    $id = $this->actingAs(User::factory()->create())
        ->postJson(route('game.session.store'), visualsV2SessionPayload(['render_tier' => 'phone', 'visuals_v2' => $visualsV2]))
        ->assertCreated()
        ->json('id');

    // MySQL stores a JSON object with its keys in its own order; SQLite keeps ours.
    expect(Arr::sortRecursive(GameSession::find($id)->context))->toBe(['in_app' => 'none', 'render_tier' => 'phone', 'visuals_v2' => $visualsV2]);
})->with(['on' => true, 'off' => false]);

it('отхвърля флаг на Графика V2, който не е булев', function () {
    $this->actingAs(User::factory()->create())
        ->postJson(route('game.session.store'), visualsV2SessionPayload(['visuals_v2' => 'maybe']))
        ->assertUnprocessable()
        ->assertJsonValidationErrors('context.visuals_v2');

    expect(GameSession::query()->count())->toBe(0);
});

it('приема броя освобождавания на каденцата в събитията като цяло число', function () {
    $session = GameSession::factory()->tracked()->mobile()->create();

    $this->actingAs($session->user)->postJson(route('game.session.events', $session), ['events' => [
        ['sequence' => 1, 'type' => 'heartbeat', 'active_ms' => 1000, 'data' => ['frame_ms' => 33.4, 'render_scale' => 0.85, 'cadence_releases' => '2']],
    ]])->assertNoContent();

    $event = $session->events()->sole();

    expect($event->data['cadence_releases'])->toBe(2)
        ->and(GameSessionPresentation::eventDetails($event))->toContain('Отпусната каденца: 2×');
});

it('отхвърля невалиден брой освобождавания на каденцата', function (mixed $value) {
    $session = GameSession::factory()->tracked()->create();

    $this->actingAs($session->user)->postJson(route('game.session.events', $session), ['events' => [
        ['sequence' => 1, 'type' => 'heartbeat', 'active_ms' => 1000, 'data' => ['cadence_releases' => $value]],
    ]])->assertUnprocessable()->assertJsonValidationErrors('events.0.data.cadence_releases');

    expect($session->events()->count())->toBe(0);
})->with(['negative' => -1, 'above the client clamp' => 1001, 'fraction' => 1.5]);

it('не показва каденцата в админа, докато не е отпусната', function () {
    $session = GameSession::factory()->tracked()->create();
    $event = $session->events()->create([
        'sequence' => 1, 'type' => 'heartbeat', 'active_ms' => 1000, 'data' => ['cadence_releases' => 0], 'received_at' => now(),
    ]);

    expect(implode(' ', GameSessionPresentation::eventDetails($event)))->not->toContain('каденца');
});

it('показва Графика V2 в контекста на карането в админа', function (bool $visualsV2, string $label) {
    $session = GameSession::factory()->tracked()->create(['context' => ['visuals_v2' => $visualsV2]]);

    $values = collect(GameSessionPresentation::context($session))->pluck('value', 'label')->all();

    expect($values)->toMatchArray(['Графика V2 (флаг)' => $label]);
})->with(['on' => [true, 'Включена'], 'off' => [false, 'Изключена']]);

it('праща флага и нивото от играта при старта на каране', function () {
    // The page reads both from the running Game, so the telemetry says what
    // actually rendered (an admin gets V2 whatever the env says).
    $page = (string) file_get_contents(resource_path('js/Pages/Game/Index.vue'));
    $tracker = (string) file_get_contents(resource_path('js/game/sessionTracker.js'));
    $game = (string) file_get_contents(resource_path('js/game/Game.js'));

    expect($page)->toContain('render_tier: game.value.renderTierName ?? null, visuals_v2: game.value.visualsV2 === true,')
        ->and($page)->not->toContain('@/game/renderTier.js')
        ->and($game)->toContain('return RENDER_TIERS[this.renderTier?.tier] ?? null;')
        ->and($tracker)->toContain('cadence_releases: Math.round(finite(values.cadenceReleases, 0, 1000)),')
        ->and($game)->toContain('cadenceReleases: this.cadenceReleases,')
        ->and($game)->toMatch('/if \(wasLocked && this\.lockedCadenceMs === 0\) \{\s*this\.cadenceReleases\+\+;/');
});
