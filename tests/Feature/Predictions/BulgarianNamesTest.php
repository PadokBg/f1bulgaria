<?php

declare(strict_types=1);

use App\Models\GameLapRecord;
use App\Models\Prediction;
use App\Models\Race;
use App\Models\User;
use Inertia\Testing\AssertableInertia as Assert;

it('names the races in „Моите прогнози“ in Bulgarian', function () {
    $user = User::factory()->create();
    $race = Race::factory()->create(['name' => 'Las Vegas Grand Prix', 'jolpica_id' => 'vegas', 'race_datetime_utc' => '2026-11-22 04:00:00']);
    Prediction::factory()->create(['user_id' => $user->id, 'race_id' => $race->id]);

    $this->actingAs($user)->get(route('predictions.index'))
        ->assertInertia(fn (Assert $page) => $page->where('predictions.0.race.name', $race->name_bg));

    expect($race->name_bg)->toContain('Лас Вегас');
});

it('names the tracks in the game box of the profile in Bulgarian', function () {
    config(['features.game' => true]);
    $user = User::factory()->create();
    GameLapRecord::factory()->create(['user_id' => $user->id, 'track_slug' => 'red_bull_ring']);

    $this->get(route('profiles.show', $user))
        ->assertInertia(fn (Assert $page) => $page->where('game.best_laps.0.name', 'Ред Бул Ринг'));
});
