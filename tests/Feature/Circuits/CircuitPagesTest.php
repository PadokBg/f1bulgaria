<?php

declare(strict_types=1);

use App\Models\Driver;
use App\Models\Race;
use App\Models\Result;
use App\Models\Season;
use App\Services\Drivers\CanonicalDriverBackfiller;
use Inertia\Testing\AssertableInertia as Assert;

beforeEach(function () {
    $this->season = Season::factory()->current()->create();
    $driver = Driver::factory()->create(['season_id' => $this->season->id, 'driver_code' => 'VER']);
    $race = Race::factory()->create(['season_id' => $this->season->id, 'jolpica_id' => 'monaco', 'circuit' => 'Circuit de Monaco']);
    Result::factory()->position(1)->create(['race_id' => $race->id, 'driver_id' => $driver->id]);
    app(CanonicalDriverBackfiller::class)->backfill();
});

it('показва списъка с писти', function () {
    $this->get('/circuits')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->component('Circuits/Index')->has('circuits', 1));
});

it('подрежда активните писти преди историческите', function () {
    $old = Season::factory()->create(['year' => 1990, 'is_current' => false]);
    Race::factory()->create(['season_id' => $old->id, 'jolpica_id' => 'estoril', 'circuit' => 'Estoril']);

    $this->get('/circuits')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->has('circuits', 2)
            ->where('circuits.0.slug', 'monaco')      // активната първа
            ->where('circuits.0.is_active', true)
            ->where('circuits.1.is_active', false)
            ->has('counts'));
});

it('филтрира само активните писти', function () {
    $old = Season::factory()->create(['year' => 1990, 'is_current' => false]);
    Race::factory()->create(['season_id' => $old->id, 'jolpica_id' => 'estoril', 'circuit' => 'Estoril']);

    $this->get('/circuits?filter=active')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('activeFilter', 'active')
            ->has('circuits', 1)
            ->where('circuits.0.slug', 'monaco'));
});

it('показва детайлната страница на писта с all-time класиране', function () {
    $this->get('/circuits/monaco')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->component('Circuits/Show')
            ->where('circuit.name', 'Circuit de Monaco')
            ->has('standings', 1)
            ->has('records')
            ->has('lastWinners'));
});

it('включва технически данни за позната писта', function () {
    $this->get('/circuits/monaco')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('technical.length_km', 3.337)
            ->where('technical.turns_count', 19)
            ->where('technical.type', 'street')
            ->where('technical.lap_record_driver', 'Lewis Hamilton'));
});

it('връща null технически данни за непозната писта', function () {
    Race::factory()->create(['season_id' => $this->season->id, 'jolpica_id' => 'estoril', 'circuit' => 'Estoril']);

    $this->get('/circuits/estoril')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('technical', null));
});

it('конфигът съдържа технически данни за активните писти', function () {
    expect(config('circuit-data.monaco.length_km'))->toBe(3.337)
        ->and(config('circuit-data.spa.turns_count'))->toBe(19)
        ->and(config('circuit-data.nonexistent'))->toBeNull();
});

it('връща 404 за несъществуваща писта', function () {
    $this->get('/circuits/nonexistent')->assertNotFound();
});

it('води към играта от писта, която я има в нея', function () {
    config(['features.game' => true]);

    $this->get('/circuits/monaco')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('gameTrack.slug', 'monaco')
            ->where('gameTrack.name', config('game-track-names-bg.monaco'))
            // Relative and with its own src: the race page links with src=race.
            ->where('gameTrack.url', '/game?track=monaco&src=circuit'));
});

it('не води към играта, докато тя е изключена', function () {
    // Also the test default: phpunit.xml does not set FEATURE_GAME.
    config(['features.game' => false]);

    $this->get('/circuits/monaco')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('gameTrack', null));
});

it('не води към играта от писта, която я няма в нея', function () {
    config(['features.game' => true]);
    Race::factory()->create(['season_id' => $this->season->id, 'jolpica_id' => 'estoril', 'circuit' => 'Estoril']);

    $this->get('/circuits/estoril')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('gameTrack', null));
});

it('крие страницата на пистата заедно с лентата, докато разделът е изключен', function () {
    config(['features.circuits' => false, 'features.game' => true]);

    $this->get('/circuits/monaco')->assertNotFound();
});

it('рисува лентата на играта с връзката от сървъра', function () {
    $page = (string) file_get_contents(resource_path('js/Pages/Circuits/Show.vue'));

    expect($page)
        ->toContain("import GameTrackStrip from '@/Components/Races/GameTrackStrip.vue';")
        ->toContain('gameTrack: { type: Object, default: null },')
        ->toContain('<GameTrackStrip v-if="gameTrack" :track="gameTrack" :href="gameTrack.url"')
        // The race page's sentence, word for word.
        ->toContain('Карай {{ gameTrack.name }} в браузъра, без инсталация.');
});
