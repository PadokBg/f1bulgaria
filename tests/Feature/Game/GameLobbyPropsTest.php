<?php

declare(strict_types=1);

use App\Models\GameLapRecord;
use App\Models\Race;
use App\Models\Season;
use App\Models\User;
use App\Services\Game\LeaderboardService;
use App\Services\Game\WeekTrackResolver;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Inertia\Testing\AssertableInertia as Assert;

/*
 * The lobby's first-minute props (growth-game-plan §2.5, §2.12): the track a
 * phone's first run starts on, whether the player already has a counted lap,
 * which tracks have no time yet, and the Bulgarian names the copy uses.
 *
 * The catalogue is put straight into its cache here, so these tests never
 * touch public/game-tracks/index.json (GamePageTest removes that file for one
 * of its cases).
 */

beforeEach(function () {
    config(['features.game' => true, 'game.sim_version' => 3]);

    Cache::put('game.tracks.index', lobbyCatalogue(['monza', 'red_bull_ring', 'baku', 'spa']), now()->addHour());
});

/**
 * @param  list<string>  $slugs
 * @return list<array{slug: string, name: string, location: string, length: int, elevation: float}>
 */
function lobbyCatalogue(array $slugs): array
{
    return array_map(fn (string $slug): array => [
        'slug' => $slug,
        'name' => "Circuit {$slug}",
        'location' => ucfirst($slug),
        'length' => 5000,
        'elevation' => 10.0,
    ], $slugs);
}

it('подава на госта пистата за първо каране, свободните писти и българските имена', function () {
    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->component('Game/Index')
            ->where('firstRunTrack', 'red_bull_ring')
            ->where('hasCountedLap', false)
            ->where('freeTracks', ['monza', 'red_bull_ring', 'baku', 'spa'])
            ->where('trackNames', [
                'monza' => 'Монца',
                'red_bull_ring' => 'Ред Бул Ринг',
                'baku' => 'Баку',
                'spa' => 'Спа',
            ])
        );
});

it('оставя старите пропове и метаданните на пистите такива, каквито бяха', function () {
    $this->get(route('game'))
        ->assertInertia(fn (Assert $page) => $page
            ->has('tracks', 4)
            ->has('tracks.0', fn (Assert $track) => $track
                ->where('slug', 'monza')
                ->has('name')
                ->has('location')
                ->has('length')
                ->has('elevation')
            )
            ->has('weekTrack')
            ->has('gameFeedback')
            ->where('simVersion', 3)
            ->has('raceVersion')
        );
});

it('следва настройката за първо каране и връща null за писта извън каталога', function () {
    config(['game.first_run_track' => 'monza']);

    $this->get(route('game'))->assertInertia(fn (Assert $page) => $page->where('firstRunTrack', 'monza'));

    config(['game.first_run_track' => 'nordschleife']);

    $this->get(route('game'))->assertInertia(fn (Assert $page) => $page->where('firstRunTrack', null));
});

it('назовава само пистите от каталога и пропуска писта без българско име', function () {
    config(['game-track-names-bg' => ['monza' => 'Монца', 'baku' => 'Баку', 'suzuka' => 'Сузука', 'spa' => '']]);

    $this->get(route('game'))
        ->assertInertia(fn (Assert $page) => $page->where('trackNames', ['monza' => 'Монца', 'baku' => 'Баку']));
});

it('брои само обиколки, които класацията брои, за „има време"', function () {
    $player = User::factory()->create();

    GameLapRecord::factory()->for($player)->create(['verify_status' => 'rejected']);
    GameLapRecord::factory()->for($player)->create(['sim_version' => 2]);
    GameLapRecord::factory()->create();

    $this->actingAs($player)->get(route('game'))
        ->assertInertia(fn (Assert $page) => $page->where('hasCountedLap', false));

    GameLapRecord::factory()->for($player)->create(['track_slug' => 'spa', 'verify_status' => 'pending']);

    $this->actingAs($player)->get(route('game'))
        ->assertInertia(fn (Assert $page) => $page->where('hasCountedLap', true));
});

it('маха от свободните само писти с обиколка, която се брои', function () {
    GameLapRecord::factory()->create(['track_slug' => 'monza', 'verify_status' => 'verified']);
    GameLapRecord::factory()->create(['track_slug' => 'monza']);
    GameLapRecord::factory()->create(['track_slug' => 'baku', 'verify_status' => 'rejected']);
    GameLapRecord::factory()->create(['track_slug' => 'spa', 'sim_version' => 2]);
    // A lap on a track the catalogue no longer has changes nothing.
    GameLapRecord::factory()->create(['track_slug' => 'hockenheim']);

    $this->get(route('game'))
        ->assertInertia(fn (Assert $page) => $page->where('freeTracks', ['red_bull_ring', 'baku', 'spa']));
});

it('пази свободните писти 10 минути и ги освобождава веднага при нова версия', function () {
    $this->get(route('game'))
        ->assertInertia(fn (Assert $page) => $page->where('freeTracks', ['monza', 'red_bull_ring', 'baku', 'spa']));

    GameLapRecord::factory()->create(['track_slug' => 'monza']);

    // Cached: the brand-new time shows up only after the window.
    $this->get(route('game'))
        ->assertInertia(fn (Assert $page) => $page->where('freeTracks', ['monza', 'red_bull_ring', 'baku', 'spa']));

    $this->travel(11)->minutes();

    $this->get(route('game'))
        ->assertInertia(fn (Assert $page) => $page->where('freeTracks', ['red_bull_ring', 'baku', 'spa']));

    // A version bump is a board reset: the key changes, so nothing stale survives.
    config(['game.sim_version' => 4]);

    $this->get(route('game'))
        ->assertInertia(fn (Assert $page) => $page->where('freeTracks', ['monza', 'red_bull_ring', 'baku', 'spa']));
});

it('записаното през класацията първо време маха пистата от свободните веднага, не след 10 минути', function () {
    $this->get(route('game'))
        ->assertInertia(fn (Assert $page) => $page->where('freeTracks', ['monza', 'red_bull_ring', 'baku', 'spa']));

    // The cache is warm; the first claimant's lap goes in through the board.
    app(LeaderboardService::class)->record(User::factory()->create(), 'red_bull_ring', 90_000, [30_000, 30_000, 30_000], null, 3);

    $this->get(route('game'))
        ->assertInertia(fn (Assert $page) => $page->where('freeTracks', ['monza', 'baku', 'spa']));
});

it('не гърми без каталог — празни пропове', function () {
    Cache::put('game.tracks.index', [], now()->addHour());

    $response = $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('firstRunTrack', null)
            ->where('freeTracks', [])
            ->where('trackNames', [])
        );

    // The page declares trackNames as an object: it must stay {} when empty.
    expect(json_encode($response->viewData('page')['props']['trackNames']))->toBe('{}');
});

it('казва на лобито дали седмицата е състезателна или ротация', function () {
    $season = Season::factory()->create(['year' => 2026]);
    Race::factory()->create(['season_id' => $season->id, 'jolpica_id' => 'yas_marina', 'circuit' => 'Yas Marina Circuit', 'race_datetime_utc' => '2026-12-06 13:00:00']);

    $this->travelTo(Carbon::parse('2026-12-03 08:00:00', 'UTC'));
    Cache::forget('game.week-track.v4');
    $this->get(route('game'))->assertInertia(fn (Assert $page) => $page
        ->where('weekTrack', 'yas_marina')
        ->where('weekTrackKind', 'race'));

    $this->travelTo(Carbon::parse('2026-12-10 08:00:00', 'UTC'));
    Cache::forget('game.week-track.v4');
    $this->get(route('game'))->assertInertia(fn (Assert $page) => $page
        ->where('weekTrack', WeekTrackResolver::ROTATION_POOL[0])
        ->where('weekTrackKind', 'rotation'));
});
