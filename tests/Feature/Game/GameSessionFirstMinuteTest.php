<?php

declare(strict_types=1);

use App\Models\GameSession;
use App\Models\GameSessionEvent;

/*
 * W4.18 on a signed-in player's run: `started` carries the load numbers, the
 * first heartbeat at or after 60 s the first minute's numbers, and every
 * terminal event the sound at the run's end. The server rounds the numbers
 * again; a value out of range refuses the batch, so the client caps them.
 */

beforeEach(function () {
    config(['features.game' => true]);
});

/**
 * @param  array<string, mixed>  $data
 * @return array<string, mixed>
 */
function firstMinuteEvent(int $sequence, string $type, array $data = []): array
{
    return ['sequence' => $sequence, 'type' => $type, 'active_ms' => $sequence * 1000, 'data' => $data];
}

it('пази времената за зареждане на started, закръглени до 100 ms, без празните', function () {
    $session = GameSession::factory()->tracked()->mobile()->create();

    $this->actingAs($session->user)->postJson(route('game.session.events', $session), ['events' => [
        firstMinuteEvent(1, 'started', ['progress' => 0, 'max_speed' => 0, 'lap_number' => 0, 'load_ms' => 16049, 'warmup_ms' => 7951, 'chunk_ms' => null, 'glb_ms' => 2250, 'tex_ms' => 600_000]),
    ]])->assertNoContent();

    $data = $session->events()->sole()->data;

    expect($data)->toMatchArray(['load_ms' => 16000, 'warmup_ms' => 8000, 'glb_ms' => 2300, 'tex_ms' => 600000])
        ->and($data)->not->toHaveKey('chunk_ms')
        ->and($data['load_ms'])->toBeInt();
});

it('пази числата от първата минута на heartbeat-а', function () {
    $session = GameSession::factory()->tracked()->create();

    $this->actingAs($session->user)->postJson(route('game.session.events', $session), ['events' => [
        firstMinuteEvent(1, 'heartbeat', ['progress' => 0.2, 'programs' => 143, 'long_frame_ms' => 125, 'stage_changes' => 2]),
        firstMinuteEvent(2, 'heartbeat', ['progress' => 0.4, 'programs' => null, 'long_frame_ms' => null, 'stage_changes' => null]),
    ]])->assertNoContent();

    $events = $session->events()->orderBy('sequence')->get();

    expect($events[0]->data)->toMatchArray(['programs' => 143, 'long_frame_ms' => 130, 'stage_changes' => 2])
        ->and($events[1]->data)->not->toHaveKeys(['programs', 'long_frame_ms', 'stage_changes'])
        ->and($events[1]->data['progress'])->toBe(0.4);
});

it('пази звука в края на всяко каране', function (string $type, array $extra) {
    $session = GameSession::factory()->tracked()->race()->create();

    $this->actingAs($session->user)->postJson(route('game.session.events', $session), ['events' => [
        firstMinuteEvent(1, $type, [...$extra, 'audio_state' => 'running', 'audio_model' => 'v6-hybrid', 'muted' => false]),
    ]])->assertNoContent();

    expect($session->events()->sole()->data)->toMatchArray(['audio_state' => 'running', 'audio_model' => 'v6-hybrid', 'muted' => false]);
})->with([
    'quit' => ['quit', []],
    'page_left' => ['page_left', []],
    'restarted' => ['restarted', []],
    'error' => ['error', ['error_code' => 'webgl_context_lost']],
    'lap_completed' => ['lap_completed', ['lap_ms' => 91000, 'lap_valid' => true, 'lap_number' => 1]],
    'race_completed' => ['race_completed', ['race_position' => 2]],
]);

it('приема непозната дума за звука, щом е по шаблона, и пропуска празното', function () {
    $session = GameSession::factory()->tracked()->create();

    $this->actingAs($session->user)->postJson(route('game.session.events', $session), ['events' => [
        firstMinuteEvent(1, 'quit', ['audio_state' => 'interrupted', 'audio_model' => 'v10', 'muted' => 1]),
        firstMinuteEvent(2, 'page_left', ['audio_state' => null, 'audio_model' => null, 'muted' => null]),
    ]])->assertNoContent();

    $events = $session->events()->orderBy('sequence')->get();

    expect($events[0]->data)->toMatchArray(['audio_state' => 'interrupted', 'audio_model' => 'v10', 'muted' => true])
        ->and($events[1]->data)->not->toHaveKeys(['audio_state', 'audio_model', 'muted']);
});

it('отказва числа извън обхвата и звук извън шаблона', function (array $data, string $error) {
    $session = GameSession::factory()->tracked()->create();

    $this->actingAs($session->user)->postJson(route('game.session.events', $session), ['events' => [firstMinuteEvent(1, 'heartbeat', $data)]])
        ->assertUnprocessable()
        ->assertJsonValidationErrors($error);

    expect(GameSessionEvent::query()->count())->toBe(0);
})->with([
    'дълъг кадър над 10 s' => [['long_frame_ms' => 12_000], 'events.0.data.long_frame_ms'],
    'отрицателни програми' => [['programs' => -1], 'events.0.data.programs'],
    'над 50 смени' => [['stage_changes' => 51], 'events.0.data.stage_changes'],
    'зареждане над 10 минути' => [['load_ms' => 600_001], 'events.0.data.load_ms'],
    'булево вместо число' => [['glb_ms' => true], 'events.0.data.glb_ms'],
    'главни букви' => [['audio_state' => 'Running'], 'events.0.data.audio_state'],
    'твърде дълга дума' => [['audio_model' => str_repeat('a', 17)], 'events.0.data.audio_model'],
    // A trailing newline never gets this far: TrimStrings drops it first.
    'интервал в думата' => [['audio_model' => 'v6 hybrid'], 'events.0.data.audio_model'],
    'muted не е булево' => [['muted' => 'maybe'], 'events.0.data.muted'],
    'непознат ключ' => [['audio_volume' => 3], 'events.0.data'],
]);

it('закръгля числата и когато клиентът е пратил дроби', function () {
    $session = GameSession::factory()->tracked()->create();

    $this->actingAs($session->user)->postJson(route('game.session.events', $session), ['events' => [
        firstMinuteEvent(1, 'heartbeat', ['programs' => 12.4, 'long_frame_ms' => 33.4, 'stage_changes' => '3']),
    ]])->assertNoContent();

    expect($session->events()->sole()->data)->toMatchArray(['programs' => 12, 'long_frame_ms' => 30, 'stage_changes' => 3]);
});
