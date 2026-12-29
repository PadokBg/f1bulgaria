<?php

declare(strict_types=1);

use App\Enums\F2SessionType;
use App\Models\F2Race;
use App\Models\F2RaceSession;
use App\Models\F2Season;
use App\Models\GameLapRecord;
use App\Models\GameRaceRecord;
use App\Models\Prediction;
use App\Models\QuizQuestion;
use App\Models\Race;
use App\Models\Season;
use App\Models\User;
use App\Services\Quiz\QuizProgressService;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Queue;
use Inertia\Testing\AssertableInertia as Assert;

beforeEach(function () {
    config(['features.game' => true, 'game.promo.desktop_hint' => true]);
    Queue::fake();
    Cache::flush();
    // Thursday of the Baku week, 15:00 Sofia.
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
});

/** The official Baku ghost's lap: read, never hardcoded (a SIM_VERSION bump regenerates it). */
function placementBakuTargetMs(): int
{
    $ghost = json_decode((string) file_get_contents(public_path('game-ghosts/baku.json')), true, 512, JSON_THROW_ON_ERROR);

    return (int) $ghost['lapMs'];
}

function bakuRace(array $attributes = []): Race
{
    return Race::factory()->create([
        'jolpica_id' => 'baku',
        'circuit' => 'Baku City Circuit',
        'race_datetime_utc' => '2026-09-26 11:00:00',
        'qualifying_datetime_utc' => '2026-09-25 12:00:00',
        ...$attributes,
    ]);
}

it('P1: the home teaser shows the weekend track, the target and short names', function () {
    bakuRace();
    $ivan = User::factory()->create(['name' => 'Иван Петров']);
    GameLapRecord::factory()->for($ivan)->create(['track_slug' => 'baku', 'lap_ms' => 171204]);
    GameRaceRecord::factory()->for(User::factory()->create(['name' => 'Георги Димитров']))
        ->create(['track_slug' => 'baku', 'total_ms' => 512345]);

    $this->get('/')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->component('Home')
            ->where('gameTeaser.name', 'Баку')
            ->where('gameTeaser.url', '/game?track=baku&src=home')
            ->where('gameTeaser.target_ms', placementBakuTargetMs())
            ->where('gameTeaser.solo_top.0.name', 'Иван П.')
            ->where('gameTeaser.race_winner.name', 'Георги Д.')
            ->where('gameTeaser.first_time_free', false)
            ->where('gameTeaser.desktop_hint', true));
});

it('P1: the home teaser is absent when the game is off', function () {
    bakuRace();
    config(['features.game' => false]);

    $this->get('/')->assertInertia(fn (Assert $page) => $page->where('gameTeaser', null));
});

it('P3/P4: a race on a game track carries the strip and the post-prediction link', function () {
    $race = bakuRace();

    $this->get(route('races.show', $race))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->component('Races/Show')
            ->where('gameTrack.name', 'Баку')
            ->where('gameTrack.url', '/game?track=baku&src=race')
            ->where('gameTrack.prediction_url', '/game?track=baku&src=prediction')
            ->where('gameTrack.target_ms', placementBakuTargetMs())
            ->where('gameTrack.first_time_free', true)
            ->where('sharerName', null));
});

it('P3: a race whose circuit is not in the game has no strip', function () {
    $race = Race::factory()->create(['jolpica_id' => 'madring', 'circuit' => 'Madring']);

    $this->get(route('races.show', $race))
        ->assertInertia(fn (Assert $page) => $page->where('gameTrack', null));

    config(['features.game' => false]);

    $this->get(route('races.show', bakuRace()))
        ->assertInertia(fn (Assert $page) => $page->where('gameTrack', null));
});

it('P4: the prediction share image carries the short name of the sharer', function () {
    $race = bakuRace();
    $user = User::factory()->create(['name' => 'Иван Петров']);

    $this->actingAs($user)
        ->get(route('races.show', $race))
        ->assertInertia(fn (Assert $page) => $page->where('sharerName', 'Иван П.'));
});

it('P5: the Tsolov page promotes the weekend track only when F2 races there', function () {
    config(['features.tsolov' => true]);
    bakuRace();

    $this->get('/tsolov')->assertInertia(fn (Assert $page) => $page->where('gameTrack', null));

    $season = F2Season::create(['year' => 2026, 'is_current' => true]);
    $f2 = F2Race::create([
        'f2_season_id' => $season->id,
        'circuit_jolpica_id' => 'baku',
        'location_name' => 'Baku',
        'country_name' => 'Azerbaijan',
        'round' => 12,
        'slug' => 'baku-2026',
    ]);
    F2RaceSession::create([
        'f2_race_id' => $f2->id,
        'session_type' => F2SessionType::SprintRace,
        'date' => '2026-09-25',
        'scheduled_at_utc' => '2026-09-25 09:00:00',
    ]);
    Cache::flush();

    $this->get('/tsolov')->assertInertia(fn (Assert $page) => $page
        ->where('gameTrack.name', 'Баку')
        ->where('gameTrack.url', '/game?track=baku&src=tsolov')
        ->where('gameTrack.tsolov_here', true));
});

it('shows short names on the game boards and the duel ghosts', function () {
    bakuRace();
    $ivan = User::factory()->create(['name' => 'Иван Петров']);
    GameLapRecord::factory()->for($ivan)->create([
        'track_slug' => 'baku',
        'lap_ms' => 171204,
        'verify_status' => 'verified',
        'ghost_frames' => 'AAAA',
        'lap_ticks' => 20544,
    ]);
    GameRaceRecord::factory()->for($ivan)->create([
        'track_slug' => 'baku',
        'total_ms' => 512345,
        'ghost_frames' => 'AAAA',
        'race_ticks' => 61000,
    ]);

    $this->getJson('/game/leaderboard/baku')
        ->assertOk()
        ->assertJsonPath('top.0.name', 'Иван П.')
        ->assertJsonPath('weekly.0.name', 'Иван П.')
        ->assertJsonPath('race_top.0.name', 'Иван П.')
        ->assertDontSee('Петров');

    $this->getJson("/game/ghost/baku/{$ivan->id}")->assertJsonPath('name', 'Иван П.');
    $this->getJson("/game/race-ghost/baku/{$ivan->id}")->assertJsonPath('name', 'Иван П.');
});

it('shows short names on the prediction league and the race predictions', function () {
    $season = Season::factory()->current()->create();
    $race = Race::factory()->past()->create(['season_id' => $season->id, 'jolpica_id' => 'monza']);
    $ivan = User::factory()->create(['name' => 'Иван Петров']);
    Prediction::factory()->for($ivan)->for($race)->locked()->create();

    $this->get('/leaderboard')
        ->assertInertia(fn (Assert $page) => $page
            ->component('Leaderboard/Index')
            ->where('leaderboard.0.name', 'Иван П.'));

    $this->get(route('races.show', $race))
        ->assertInertia(fn (Assert $page) => $page->where('otherPredictions.0.user', 'Иван П.'));
});

it('shows short names on the quiz board', function () {
    $ivan = User::factory()->create(['name' => 'Иван Петров']);
    $question = QuizQuestion::factory()->create();
    $ivan->answeredQuizQuestions()->attach($question->id, ['answered_at' => now(), 'first_correct_at' => now()]);

    expect(app(QuizProgressService::class)->leaderboard()->first()['name'])->toBe('Иван П.');
});
