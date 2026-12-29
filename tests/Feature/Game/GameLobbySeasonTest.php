<?php

declare(strict_types=1);

use App\Enums\F2SessionType;
use App\Models\ChannelPost;
use App\Models\F2Race;
use App\Models\F2RaceSession;
use App\Models\F2Season;
use App\Models\Prediction;
use App\Models\Race;
use App\Models\Season;
use App\Models\User;
use App\Services\Game\GameLobbyState;
use App\Services\Game\WeekTrackResolver;
use App\Services\Telegram\Formatters\GameChallengeFormatter;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Queue;
use Inertia\Testing\AssertableInertia as Assert;

/*
 * The season around the lobby (W5.9, W5.11, H2): the order of the tracks
 * along the F1 calendar, each circuit's real lap record, whether Tsolov races
 * on this week's track, and the prediction league's invitation.
 *
 * Fixtures use the production shape of a race row (races.circuit is the
 * display name, races.jolpica_id the game's track key) and the real catalogue
 * (public/game-tracks/index.json), as GameOffSeasonRotationTest does.
 */

beforeEach(function () {
    config(['features.game' => true, 'features.tsolov' => false, 'game.promo.desktop_hint' => true]);
    Queue::fake();
    Cache::flush();
});

/**
 * The catalogue's slugs in its own order, from the file the page reads.
 *
 * @return list<string>
 */
function lobbySeasonCatalogue(): array
{
    $tracks = json_decode((string) file_get_contents(public_path('game-tracks/index.json')), true, 512, JSON_THROW_ON_ERROR);

    return array_map(fn (array $track): string => (string) $track['slug'], $tracks);
}

/**
 * The expected seasonTracks: the given head, then every other catalogue
 * track as a classic, in catalogue order.
 *
 * @param  list<array{slug: string, round: int|null, dateUtc: string|null, status: string}>  $head
 * @return list<array{slug: string, round: int|null, dateUtc: string|null, status: string}>
 */
function lobbySeasonOrder(array $head): array
{
    $classics = array_diff(lobbySeasonCatalogue(), array_column($head, 'slug'));

    foreach ($classics as $slug) {
        $head[] = ['slug' => $slug, 'round' => null, 'dateUtc' => null, 'status' => 'classic'];
    }

    return $head;
}

/**
 * Autumn 2026 with explicit rounds (UTC). Madring is not in the game.
 * Qualifying is set on every race: the factory derives it from its own
 * random date, which would make the prediction lock random.
 *
 * @return array<string, Race>
 */
function lobbySeasonMidCalendar(): array
{
    $season = Season::factory()->create(['year' => 2026, 'is_current' => true]);
    $rounds = [
        'monza' => [15, 'Autodromo Nazionale di Monza', '2026-09-06 13:00:00', '2026-09-05 14:00:00'],
        'madring' => [16, 'Madring', '2026-09-13 13:00:00', '2026-09-12 14:00:00'],
        'baku' => [17, 'Baku City Circuit', '2026-09-26 11:00:00', '2026-09-25 12:00:00'],
        'marina_bay' => [18, 'Marina Bay Street Circuit', '2026-10-11 12:00:00', '2026-10-10 13:00:00'],
        'americas' => [19, 'Circuit of the Americas', '2026-10-25 20:00:00', '2026-10-24 21:00:00'],
        'rodriguez' => [20, 'Autódromo Hermanos Rodríguez', '2026-11-01 20:00:00', '2026-10-31 21:00:00'],
    ];

    $races = [];
    foreach ($rounds as $slug => [$round, $circuit, $raceAt, $qualifyingAt]) {
        $races[$slug] = Race::factory()->create([
            'season_id' => $season->id,
            'jolpica_id' => $slug,
            'round' => $round,
            'circuit' => $circuit,
            'race_datetime_utc' => $raceAt,
            'qualifying_datetime_utc' => $qualifyingAt,
        ]);
    }

    return $races;
}

/**
 * The last six rounds of 2026 (UTC), optionally with the 2027 opener synced:
 * GameOffSeasonRotationTest's rotationCalendar(), copied so this file runs on
 * its own. Rounds come from the factory, so tests read them from the models.
 * The opener's qualifying is explicit: the prediction lock reads it.
 *
 * @return array<string, Race>
 */
function lobbySeasonRotationCalendar(bool $withOpener = false): array
{
    $season = Season::factory()->create(['year' => 2026, 'is_current' => true]);
    $rounds = [
        'americas' => ['Circuit of the Americas', '2026-10-25 20:00:00'],
        'rodriguez' => ['Autódromo Hermanos Rodríguez', '2026-11-01 20:00:00'],
        'interlagos' => ['Autódromo José Carlos Pace', '2026-11-08 17:00:00'],
        'vegas' => ['Las Vegas Strip Street Circuit', '2026-11-22 04:00:00'],
        'losail' => ['Losail International Circuit', '2026-11-29 16:00:00'],
        'yas_marina' => ['Yas Marina Circuit', '2026-12-06 13:00:00'],
    ];

    $races = [];
    foreach ($rounds as $slug => [$circuit, $at]) {
        $races[$slug] = Race::factory()->create([
            'season_id' => $season->id,
            'jolpica_id' => $slug,
            'circuit' => $circuit,
            'race_datetime_utc' => $at,
        ]);
    }

    if ($withOpener) {
        $races['albert_park'] = Race::factory()->create([
            'season_id' => Season::factory()->create(['year' => 2027])->id,
            'jolpica_id' => 'albert_park',
            'circuit' => 'Albert Park Grand Prix Circuit',
            'race_datetime_utc' => '2027-03-07 05:00:00',
            'qualifying_datetime_utc' => '2027-03-06 05:00:00',
        ]);
    }

    return $races;
}

/** Thursday 10.12.2026: the first week of the off-season rotation. */
function lobbySeasonRotationDay(): Carbon
{
    return Carbon::parse('2026-12-10 12:00:00', 'UTC');
}

/**
 * Baku's 2026 weekend with Formula 2 on the bill (GameWeekPromoTest's
 * shape): Madring the week before, then Baku on Saturday 26.09 with the F2
 * feature race on Friday.
 */
function lobbySeasonBakuF2Week(): Race
{
    $season = Season::factory()->create(['year' => 2026, 'is_current' => true]);

    Race::factory()->create([
        'season_id' => $season->id,
        'jolpica_id' => 'madring',
        'circuit' => 'Madring',
        'race_datetime_utc' => '2026-09-13 13:00:00',
        'qualifying_datetime_utc' => '2026-09-12 14:00:00',
    ]);
    $baku = Race::factory()->create([
        'season_id' => $season->id,
        'jolpica_id' => 'baku',
        'circuit' => 'Baku City Circuit',
        'race_datetime_utc' => '2026-09-26 11:00:00',
        'qualifying_datetime_utc' => '2026-09-25 12:00:00',
    ]);

    $f2Season = F2Season::create(['year' => 2026, 'is_current' => true]);
    $f2Baku = F2Race::create([
        'f2_season_id' => $f2Season->id,
        'circuit_jolpica_id' => 'baku',
        'location_name' => 'Baku',
        'country_name' => 'Azerbaijan',
        'round' => 12,
        'slug' => 'baku-2026',
    ]);
    // Production stores placeholder times with time_tbc; only the day matters.
    F2RaceSession::create([
        'f2_race_id' => $f2Baku->id,
        'session_type' => F2SessionType::FeatureRace,
        'date' => '2026-09-25',
        'scheduled_at_utc' => '2026-09-25 20:00:00',
        'time_tbc' => true,
    ]);

    return $baku;
}

it('подрежда пистите по сезона: следващата, предстоящите, изкараните и класиките', function () {
    // Thursday 01.10: the gap week between Baku and Singapore. The next race
    // is still next, even though its week has not opened.
    $this->travelTo(Carbon::parse('2026-10-01 10:00:00', 'UTC'));
    lobbySeasonMidCalendar();
    $catalogue = lobbySeasonCatalogue();

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('seasonTracks', lobbySeasonOrder([
                ['slug' => 'marina_bay', 'round' => 18, 'dateUtc' => '2026-10-11T12:00:00+00:00', 'status' => 'next'],
                ['slug' => 'americas', 'round' => 19, 'dateUtc' => '2026-10-25T20:00:00+00:00', 'status' => 'remaining'],
                ['slug' => 'rodriguez', 'round' => 20, 'dateUtc' => '2026-11-01T20:00:00+00:00', 'status' => 'remaining'],
                // Madring (round 16) is not in the game, so it is not here.
                ['slug' => 'baku', 'round' => 17, 'dateUtc' => '2026-09-26T11:00:00+00:00', 'status' => 'past'],
                ['slug' => 'monza', 'round' => 15, 'dateUtc' => '2026-09-06T13:00:00+00:00', 'status' => 'past'],
            ]))
            ->has('seasonTracks', count($catalogue))
            // The badge keeps coming from the week: none in a gap week.
            ->where('weekTrack', null)
            // The catalogue and the first-run plan do not change.
            ->has('tracks', count($catalogue))
            ->where('tracks.0.slug', $catalogue[0])
            ->where('firstRunTrack', config('game.first_run_track'))
            ->where('trackNames.monza', config('game-track-names-bg.monza')));
});

it('в ротационната седмица слага пистата на ротацията първа, после изкарания сезон', function () {
    $this->travelTo(lobbySeasonRotationDay());
    $races = lobbySeasonRotationCalendar();

    $past = [];
    foreach (['yas_marina', 'losail', 'vegas', 'interlagos', 'rodriguez', 'americas'] as $slug) {
        $past[] = [
            'slug' => $slug,
            'round' => $races[$slug]->round,
            'dateUtc' => $races[$slug]->race_datetime_utc->copy()->utc()->toIso8601String(),
            'status' => 'past',
        ];
    }
    $expected = lobbySeasonOrder([
        ['slug' => WeekTrackResolver::ROTATION_POOL[0], 'round' => null, 'dateUtc' => null, 'status' => 'next'],
        ...$past,
    ]);

    expect($past[0]['dateUtc'])->toBe('2026-12-06T13:00:00+00:00')
        ->and(array_slice($expected, 7))->toHaveCount(17)
        ->and(array_unique(array_column(array_slice($expected, 7), 'status')))->toBe(['classic']);

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('seasonTracks', $expected)
            ->where('weekTrack', 'imola')
            ->where('weekTrackKind', 'rotation'));
});

it('в ротационната седмица показва откриването на новия сезон като предстоящо', function () {
    $this->travelTo(lobbySeasonRotationDay());
    $races = lobbySeasonRotationCalendar(withOpener: true);

    $past = [];
    foreach (['yas_marina', 'losail', 'vegas', 'interlagos', 'rodriguez', 'americas'] as $slug) {
        $past[] = [
            'slug' => $slug,
            'round' => $races[$slug]->round,
            'dateUtc' => $races[$slug]->race_datetime_utc->copy()->utc()->toIso8601String(),
            'status' => 'past',
        ];
    }
    $expected = lobbySeasonOrder([
        ['slug' => 'imola', 'round' => null, 'dateUtc' => null, 'status' => 'next'],
        ['slug' => 'albert_park', 'round' => $races['albert_park']->round, 'dateUtc' => '2027-03-07T05:00:00+00:00', 'status' => 'remaining'],
        ...$past,
    ]);

    expect(array_slice($expected, 8))->toHaveCount(16);

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('seasonTracks', $expected)
            ->where('weekTrackKind', 'rotation'));
});

it('показва всяка писта веднъж: по-ранната група печели', function () {
    // A rotation track that also raced in the season stays the week's track,
    // with no round or date: the rotation is not that race.
    $this->travelTo(lobbySeasonRotationDay());
    $races = lobbySeasonRotationCalendar();
    Race::factory()->create([
        'season_id' => $races['americas']->season_id,
        'jolpica_id' => 'imola',
        'circuit' => 'Autodromo Enzo e Dino Ferrari',
        'race_datetime_utc' => '2026-05-17 13:00:00',
        'qualifying_datetime_utc' => '2026-05-16 14:00:00',
    ]);

    $tracks = $this->get(route('game'))->assertOk()->viewData('page')['props']['seasonTracks'];

    expect(array_column($tracks, 'slug'))->toBe(array_values(array_unique(array_column($tracks, 'slug'))))
        ->and($tracks)->toHaveCount(count(lobbySeasonCatalogue()))
        ->and($tracks[0])->toBe(['slug' => 'imola', 'round' => null, 'dateUtc' => null, 'status' => 'next'])
        ->and(array_column(array_filter($tracks, fn (array $track): bool => $track['status'] === 'past'), 'slug'))
        ->toBe(['yas_marina', 'losail', 'vegas', 'interlagos', 'rodriguez', 'americas']);
});

it('при двоен кръг на една писта показва само кръга на седмицата', function () {
    // Austria 2020: the week's race is the second round at the track, and the
    // first round is not repeated as run.
    $this->travelTo(Carbon::parse('2020-07-09 12:00:00', 'UTC'));
    $season2020 = Season::factory()->create(['year' => 2020]);
    foreach ([[1, '2020-07-05 13:00:00'], [2, '2020-07-12 13:00:00']] as [$round, $at]) {
        Race::factory()->create([
            'season_id' => $season2020->id,
            'jolpica_id' => 'red_bull_ring',
            'round' => $round,
            'circuit' => 'Red Bull Ring',
            'race_datetime_utc' => $at,
            'qualifying_datetime_utc' => Carbon::parse($at, 'UTC')->subDay(),
        ]);
    }
    Race::factory()->create([
        'season_id' => $season2020->id,
        'jolpica_id' => 'hungaroring',
        'round' => 3,
        'circuit' => 'Hungaroring',
        'race_datetime_utc' => '2020-07-19 13:00:00',
        'qualifying_datetime_utc' => '2020-07-18 13:00:00',
    ]);

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('seasonTracks', lobbySeasonOrder([
            ['slug' => 'red_bull_ring', 'round' => 2, 'dateUtc' => '2020-07-12T13:00:00+00:00', 'status' => 'next'],
            ['slug' => 'hungaroring', 'round' => 3, 'dateUtc' => '2020-07-19T13:00:00+00:00', 'status' => 'remaining'],
        ])));
});

it('без календар и без каталог не гърми', function () {
    // No race at all: no week, so every track is a classic, in catalogue order.
    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('seasonTracks', lobbySeasonOrder([])));

    // An empty catalogue: an empty list and an empty object, not a list.
    $props = app(GameLobbyState::class)->props(null, []);

    expect($props['seasonTracks'])->toBe([])
        ->and($props['lapRecords'])->toBeInstanceOf(stdClass::class)
        ->and(json_encode($props['lapRecords']))->toBe('{}');

    Cache::put('game.tracks.index', [], now()->addHour());

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('seasonTracks', [])
            ->where('lapRecords', [])
            ->where('firstRunTrack', null));
});

it('чете сезона с най-много три заявки', function () {
    $this->travelTo(lobbySeasonRotationDay());
    lobbySeasonRotationCalendar(withOpener: true);
    $lobby = app(GameLobbyState::class);
    $catalogue = lobbySeasonCatalogue();
    // The page asks the resolver first (weekTrack, weekTrackKind), so its
    // hour-long cache is warm by the time the lobby reads the season.
    app(WeekTrackResolver::class)->resolve();

    DB::flushQueryLog();
    DB::enableQueryLog();
    $tracks = $lobby->seasonTracks($catalogue);
    $queries = count(DB::getQueryLog());
    DB::disableQueryLog();

    // The rotation week is the costliest path: the season, its races and the opener.
    expect($queries)->toBeLessThanOrEqual(3)
        ->and($tracks)->toHaveCount(count($catalogue))
        ->and($tracks[1])->toMatchArray(['slug' => 'albert_park', 'status' => 'remaining']);
});

it('пресмята статусите при всяко извикване, не ги пази', function () {
    $this->travelTo(Carbon::parse('2026-10-01 10:00:00', 'UTC'));
    lobbySeasonMidCalendar();
    $lobby = app(GameLobbyState::class);
    $catalogue = lobbySeasonCatalogue();
    $statusOf = fn (string $slug): string => collect($lobby->seasonTracks($catalogue))->firstWhere('slug', $slug)['status'];

    expect($statusOf('americas'))->toBe('remaining')
        ->and($statusOf('rodriguez'))->toBe('remaining');

    // Thursday 29.10: Austin raced on Sunday and its three days are over;
    // Mexico's week is open. The same instance answers from the new now().
    $this->travelTo(Carbon::parse('2026-10-29 12:00:00', 'UTC'));

    expect($statusOf('americas'))->toBe('past')
        ->and($statusOf('rodriguez'))->toBe('next');
});

it('нарича ротацията извън сезона „Зимна купа“ навсякъде, където я показва', function () {
    $name = GameChallengeFormatter::OFF_SEASON_SERIES_NAME;
    expect($name)->toBe('Зимна купа');

    // The channel's post of the week, from the calendar on.
    $this->travelTo(lobbySeasonRotationDay());
    lobbySeasonRotationCalendar();
    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    expect(ChannelPost::query()->where('kind', 'game_challenge')->sole()->body)
        ->toStartWith("🏁 <b>{$name} · Пистата на седмицата: Имола</b>\n");

    // The lobby's badge, the chip of a phone's first run and the home page
    // write it themselves, each only for a week of the rotation.
    $onRotation = [
        'Components/Game/GameTrackCard.vue' => "weekTrackKind === 'rotation' ? '{$name}' :",
        'Components/Game/GameLobbyHero.vue' => "weekChip.rotation ? '{$name}' :",
        'Components/Homepage/GameTeaserWidget.vue' => "teaser.kind === 'rotation' ? 'Игра · {$name}' :",
    ];

    foreach ($onRotation as $file => $shown) {
        $source = (string) file_get_contents(resource_path("js/{$file}"));

        expect($source)->toContain($shown)
            ->and(substr_count($source, $name))->toBe(1);
    }
});

it('в състезателна седмица не споменава „Зимна купа“ в канала', function () {
    // Thursday 03.12: Abu Dhabi's week.
    $this->travelTo(Carbon::parse('2026-12-03 12:00:00', 'UTC'));
    lobbySeasonRotationCalendar();
    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    expect(ChannelPost::query()->where('kind', 'game_challenge')->sole()->body)
        ->toStartWith("🏁 <b>Пистата на седмицата: Абу Даби</b>\n")
        ->not->toContain(GameChallengeFormatter::OFF_SEASON_SERIES_NAME);
});

it('дава истинския рекорд на всяка писта от каталога', function () {
    $catalogue = lobbySeasonCatalogue();

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->has('lapRecords', count($catalogue))
            ->where('lapRecords.monza', [
                'time' => '1:21.046',
                'driver' => config('driver-names-bg.rubens-barrichello'),
                'year' => 2004,
            ])
            // The Bulgarian spelling from config/driver-names-bg.php, as for every other record.
            ->where('lapRecords.bahrain', ['time' => '1:31.447', 'driver' => 'Педро де ла Роса', 'year' => 2005])
            // No record the owner trusts in config/circuit-data.php.
            ->where('lapRecords.catalunya', null)
            ->where('lapRecords.marina_bay', null)
            ->where('lapRecords.vegas', null)
            ->where('lapRecords.losail', null));

    expect(config('driver-names-bg.rubens-barrichello'))->toBeString()->not->toBe('Rubens Barrichello');
});

it('казва, че Цолов кара на пистата на уикенда само в седмицата на Ф2 и при включен раздел', function () {
    config(['features.tsolov' => true]);
    lobbySeasonBakuF2Week();

    // Thursday 24.09, Baku week.
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('tsolovHere', true));

    // A week early (Thursday 17.09) it is not „this weekend" yet.
    Cache::flush();
    $this->travelTo(Carbon::parse('2026-09-17 07:00:00', 'UTC'));
    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('tsolovHere', false));
});

it('не говори за Цолов при изключен раздел', function () {
    lobbySeasonBakuF2Week();
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('tsolovHere', false));
});

it('не говори за Цолов в ротационната седмица: няма състезателен уикенд', function () {
    config(['features.tsolov' => true]);
    $this->travelTo(lobbySeasonRotationDay());
    lobbySeasonRotationCalendar();

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('weekTrackKind', 'rotation')
            ->where('tsolovHere', false));
});

it('кани играча да прогнозира следващия кръг, докато не е прогнозирал', function () {
    $this->travelTo(Carbon::parse('2026-10-01 10:00:00', 'UTC'));
    $singapore = lobbySeasonMidCalendar()['marina_bay'];
    $user = User::factory()->create();

    $this->actingAs($user)
        ->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('nextPredictionCta', [
            'raceNameBg' => $singapore->name_bg,
            // Five minutes before qualifying, in UTC.
            'lockAtUtc' => '2026-10-10T12:55:00+00:00',
            'guest' => false,
            'url' => route('races.show', $singapore),
        ]));

    Prediction::factory()->create(['user_id' => $user->id, 'race_id' => $singapore->id]);

    $this->actingAs($user)
        ->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('nextPredictionCta', null));
});

it('кани госта към регистрация и мълчи след заключването', function () {
    $this->travelTo(Carbon::parse('2026-10-01 10:00:00', 'UTC'));
    $singapore = lobbySeasonMidCalendar()['marina_bay'];

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('nextPredictionCta', [
            'raceNameBg' => $singapore->name_bg,
            'lockAtUtc' => '2026-10-10T12:55:00+00:00',
            'guest' => true,
            'url' => route('register'),
        ]));

    $this->travelTo(Carbon::parse('2026-10-10 12:55:00', 'UTC'));

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('nextPredictionCta', null));
});

it('извън сезона мълчи, докато следващият календар не е зареден', function () {
    $this->travelTo(lobbySeasonRotationDay());
    lobbySeasonRotationCalendar();

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('nextPredictionCta', null));
});

it('извън сезона кани към откриването, щом то е в календара', function () {
    // The 2027 calendar is synced: the opener is open until its own lock.
    $this->travelTo(lobbySeasonRotationDay());
    $opener = lobbySeasonRotationCalendar(withOpener: true)['albert_park'];

    $this->actingAs(User::factory()->create())
        ->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('nextPredictionCta', [
            'raceNameBg' => $opener->name_bg,
            'lockAtUtc' => '2027-03-06T04:55:00+00:00',
            'guest' => false,
            'url' => route('races.show', $opener),
        ]));
});
