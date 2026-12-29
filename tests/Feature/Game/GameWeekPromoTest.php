<?php

declare(strict_types=1);

use App\Enums\F2SessionType;
use App\Models\F2Race;
use App\Models\F2RaceSession;
use App\Models\F2Season;
use App\Models\GameLapRecord;
use App\Models\GameRaceRecord;
use App\Models\Race;
use App\Models\User;
use App\Services\Game\GameWeekPromo;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Queue;

beforeEach(function () {
    config(['features.game' => true, 'features.tsolov' => false, 'game.promo.desktop_hint' => true]);
    Queue::fake();
    Cache::flush();
});

/**
 * The autumn 2026 calendar as production stores it: races.circuit is the
 * display name, races.jolpica_id is the game's track key.
 *
 * @return array<string, Race>
 */
function promoCalendar2026(): array
{
    return [
        'madring' => Race::factory()->create(['jolpica_id' => 'madring', 'circuit' => 'Madring', 'race_datetime_utc' => '2026-09-13 13:00:00']),
        'baku' => Race::factory()->create(['jolpica_id' => 'baku', 'circuit' => 'Baku City Circuit', 'race_datetime_utc' => '2026-09-26 11:00:00']),
        'marina_bay' => Race::factory()->create(['jolpica_id' => 'marina_bay', 'circuit' => 'Marina Bay Street Circuit', 'race_datetime_utc' => '2026-10-11 12:00:00']),
    ];
}

/** Thursday 24.09.2026, 15:00 Sofia — Baku week. */
function bakuThursday(): Carbon
{
    return Carbon::parse('2026-09-24 12:00:00', 'UTC');
}

/**
 * The official ghost's lap straight from public/game-ghosts/{slug}.json. A
 * SIM_VERSION bump regenerates every ghost, so a hardcoded time would break
 * these tests while the code is right.
 */
function promoGhostLapMs(string $slug): int
{
    $ghost = json_decode((string) file_get_contents(public_path("game-ghosts/{$slug}.json")), true, 512, JSON_THROW_ON_ERROR);

    expect($ghost['lapMs'] ?? null)->toBeInt()->toBeGreaterThan(0);

    return $ghost['lapMs'];
}

it('builds the weekend promo from the real calendar', function () {
    $this->travelTo(bakuThursday());
    $calendar = promoCalendar2026();

    $ivan = User::factory()->create(['name' => 'Иван Петров']);
    $maria = User::factory()->create(['name' => 'Мария Иванова-Стоянова']);
    $veteran = User::factory()->create(['name' => 'Стефан Стоянов']);
    $racer = User::factory()->create(['name' => 'Георги Димитров']);

    GameLapRecord::factory()->for($ivan)->create(['track_slug' => 'baku', 'lap_ms' => 171204]);
    GameLapRecord::factory()->for($maria)->create(['track_slug' => 'baku', 'lap_ms' => 172000]);
    // Faster, but driven before the week started: all-time only.
    GameLapRecord::factory()->for($veteran)->create([
        'track_slug' => 'baku',
        'lap_ms' => 160000,
        'created_at' => Carbon::parse('2026-09-01 10:00:00', 'UTC'),
    ]);

    GameRaceRecord::factory()->for($racer)->create(['track_slug' => 'baku', 'total_ms' => 512345]);
    // A faster race from the old RACE_VERSION never counts.
    GameRaceRecord::factory()->for($veteran)->create([
        'track_slug' => 'baku',
        'total_ms' => 400000,
        'race_version' => (int) config('game.race_version') - 1,
    ]);

    $promo = app(GameWeekPromo::class)->current('home');

    expect($promo)
        ->slug->toBe('baku')
        ->name->toBe('Баку')
        ->full_name->toBe('Baku City Circuit')
        ->race_id->toBe($calendar['baku']->id)
        ->url->toBe('/game?track=baku&src=home')
        // public/game-ghosts/baku.json — never hardcoded in copy.
        ->target_ms->toBe(promoGhostLapMs('baku'))
        ->solo_scope->toBe('week')
        ->first_time_free->toBeFalse()
        ->desktop_hint->toBeTrue()
        ->and(array_column($promo['solo_top'], 'name'))->toBe(['Иван П.', 'Мария И.'])
        ->and($promo['solo_top'][0]['lap_ms'])->toBe(171204)
        // One lap and three laps never share a board.
        ->and($promo['solo_top'][0])->not->toHaveKey('total_ms')
        ->and($promo['race_winner'])->toBe([
            'user_id' => $racer->id,
            'name' => 'Георги Д.',
            'total_ms' => 512345,
            'weekly' => true,
            // The board the row comes from: the factory race is today's
            // Шампион · Пълно, the hardest board.
            'laps' => (int) config('game.race.total_laps'),
            'level' => 'champion',
            'board_label' => 'Шампион, 3 обиколки',
        ])
        // Baku is still to be raced on Thursday.
        ->and($promo['next_track'])->toBe(['slug' => 'baku', 'name' => 'Баку']);

    expect(json_encode($promo, JSON_UNESCAPED_UNICODE))
        ->not->toContain('Петров')
        ->not->toContain('Стоянова')
        ->not->toContain('Димитров');
});

it('points at the next game track once the weekend is over', function () {
    promoCalendar2026();

    // Monday 28.09: the resolver still holds Baku for three days.
    $this->travelTo(Carbon::parse('2026-09-28 07:00:00', 'UTC'));

    $promo = app(GameWeekPromo::class)->current();

    expect($promo['slug'])->toBe('baku')
        ->and($promo['next_track'])->toBe(['slug' => 'marina_bay', 'name' => 'Сингапур'])
        ->and($promo['url'])->toBe('/game?track=baku');
});

it('tells the weekend track apart from the next one in a gap week', function () {
    promoCalendar2026();

    $this->travelTo(bakuThursday());
    expect(app(GameWeekPromo::class)->current()['this_week'])->toBeTrue();

    // Thursday 01.10: no race this weekend, the resolver already holds Singapore.
    $this->travelTo(Carbon::parse('2026-10-01 07:00:00', 'UTC'));
    Cache::flush();

    expect(app(GameWeekPromo::class)->current())
        ->slug->toBe('marina_bay')
        ->name->toBe('Сингапур')
        ->this_week->toBeFalse();
});

it('says the first valid time is still free on an empty track', function () {
    $this->travelTo(bakuThursday());
    promoCalendar2026();

    $promo = app(GameWeekPromo::class)->current('home');

    expect($promo)
        ->first_time_free->toBeTrue()
        ->solo_top->toBe([])
        ->solo_scope->toBe('week')
        ->race_winner->toBeNull()
        ->target_ms->toBe(promoGhostLapMs('baku'));
});

it('falls back to the all-time board when nobody drove this week', function () {
    $this->travelTo(bakuThursday());
    promoCalendar2026();

    $old = User::factory()->create(['name' => 'Стефан Стоянов']);
    GameLapRecord::factory()->for($old)->create([
        'track_slug' => 'baku',
        'lap_ms' => 170000,
        'created_at' => Carbon::parse('2026-09-01 10:00:00', 'UTC'),
    ]);
    GameRaceRecord::factory()->for($old)->create([
        'track_slug' => 'baku',
        'total_ms' => 520000,
        'created_at' => Carbon::parse('2026-09-01 10:00:00', 'UTC'),
    ]);

    $promo = app(GameWeekPromo::class)->current();

    expect($promo)
        ->first_time_free->toBeFalse()
        ->solo_scope->toBe('all')
        ->and(array_column($promo['solo_top'], 'name'))->toBe(['Стефан С.'])
        ->and($promo['race_winner']['weekly'])->toBeFalse();
});

it('shows the race from the hardest board that has one, never a sprint ranked against a full race', function () {
    $this->travelTo(bakuThursday());
    promoCalendar2026();

    $novice = User::factory()->create(['name' => 'Мария Новакова']);
    $pilot = User::factory()->create(['name' => 'Петър Пилотов']);
    $champion = User::factory()->create(['name' => 'Стефан Стоянов']);

    // This week: a fast Новак sprint and a slow Пилот full race. Last month:
    // a Шампион race, the all-time headline only.
    GameRaceRecord::factory()->for($novice)->board('novak', 1)->create(['track_slug' => 'baku', 'total_ms' => 110000]);
    GameRaceRecord::factory()->for($pilot)->board('pilot', 3)->create(['track_slug' => 'baku', 'total_ms' => 530000]);
    GameRaceRecord::factory()->for($champion)->create([
        'track_slug' => 'baku',
        'total_ms' => 500000,
        'created_at' => Carbon::parse('2026-09-01 10:00:00', 'UTC'),
    ]);

    expect(app(GameWeekPromo::class)->current()['race_winner'])->toBe([
        'user_id' => $pilot->id,
        'name' => 'Петър П.',
        'total_ms' => 530000,
        'weekly' => true,
        'laps' => 3,
        'level' => 'pilot',
        'board_label' => 'Пилот, 3 обиколки',
    ]);

    // A quiet week falls back to the hardest board of all time.
    $this->travelTo(Carbon::parse('2026-10-08 12:00:00', 'UTC'));
    Cache::flush();
    GameRaceRecord::query()->update(['track_slug' => 'marina_bay', 'created_at' => Carbon::parse('2026-09-01 10:00:00', 'UTC')]);

    expect(app(GameWeekPromo::class)->current()['race_winner'])
        ->user_id->toBe($champion->id)
        ->weekly->toBeFalse()
        ->board_label->toBe('Шампион, 3 обиколки');
});

it('stays silent when the game is off or no calendar race is on a game track', function () {
    $this->travelTo(bakuThursday());

    // Madring is not in the game.
    Race::factory()->create(['jolpica_id' => 'madring', 'circuit' => 'Madring', 'race_datetime_utc' => '2026-09-26 11:00:00']);

    expect(app(GameWeekPromo::class)->current())->toBeNull();

    promoCalendar2026();
    Cache::flush();
    config(['features.game' => false]);

    expect(app(GameWeekPromo::class)->current())->toBeNull()
        ->and(app(GameWeekPromo::class)->forTrack('baku'))->toBeNull();
});

it('caches the promo for ten minutes', function () {
    $this->travelTo(bakuThursday());
    promoCalendar2026();

    expect(app(GameWeekPromo::class)->current()['first_time_free'])->toBeTrue();

    GameLapRecord::factory()->for(User::factory()->create(['name' => 'Иван Петров']))
        ->create(['track_slug' => 'baku', 'lap_ms' => 171204]);

    expect(app(GameWeekPromo::class)->current()['first_time_free'])->toBeTrue();

    $this->travel(11)->minutes();

    expect(app(GameWeekPromo::class)->current())
        ->first_time_free->toBeFalse()
        ->and(app(GameWeekPromo::class)->current()['solo_top'][0]['name'])->toBe('Иван П.');
});

it('applies the desktop hint toggle at once, not after the cache expires', function () {
    $this->travelTo(bakuThursday());
    promoCalendar2026();

    expect(app(GameWeekPromo::class)->current()['desktop_hint'])->toBeTrue();

    config(['game.promo.desktop_hint' => false]);

    expect(app(GameWeekPromo::class)->current()['desktop_hint'])->toBeFalse()
        ->and(app(GameWeekPromo::class)->forTrack('baku')['desktop_hint'])->toBeFalse();
});

it('reads the target from the official ghost and refuses a ghost from another sim version', function () {
    $promo = app(GameWeekPromo::class);

    expect($promo->targetMs('red_bull_ring'))->toBe(promoGhostLapMs('red_bull_ring'))
        ->and($promo->targetMs('madring'))->toBeNull()
        ->and($promo->targetMs('../game-tracks/index'))->toBeNull();

    config(['game.sim_version' => (int) config('game.sim_version') + 1]);

    expect($promo->targetMs('red_bull_ring'))->toBeNull();
});

it('W3.6: Чичо Падок за страницата идва от официалния дух, с неговите цели, и никога от дух на друга версия', function () {
    $promo = app(GameWeekPromo::class);
    $ghost = json_decode((string) file_get_contents(public_path('game-ghosts/red_bull_ring.json')), true, 512, JSON_THROW_ON_ERROR);
    $official = $promo->officialTarget('red_bull_ring');

    // Сребро is the ghost's own lap: the same number every promo calls „Цел".
    expect($official['lap_ms'] ?? null)->toBe(promoGhostLapMs('red_bull_ring'))
        ->and($official['lap_ms'])->toBe($promo->targetMs('red_bull_ring'))
        ->and($official['sectors_ms'])->toBe($ghost['sectorsMs'])
        ->and($promo->officialTarget('madring'))->toBeNull()
        ->and($promo->officialTarget('../game-tracks/index'))->toBeNull();

    config(['game.sim_version' => (int) config('game.sim_version') + 1]);

    expect($promo->officialTarget('red_bull_ring'))->toBeNull();
});

it('W3.6: целите на Чичо Падок минават само с положително време и три сектора', function () {
    $sim = (int) config('game.sim_version');
    $ghost = [
        'v' => $sim,
        'lapMs' => 89708,
        'sectorsMs' => [38508, 25092, 26108],
        'tiers' => [
            'bronze' => ['lapMs' => 93300, 'sectorsMs' => [40050, 26100, 27150]],
            'silver' => ['lapMs' => 89708, 'sectorsMs' => [38508, 25092, 26108]],
            'gold' => ['lapMs' => 87000, 'sectorsMs' => [37300, 24400, null]],
            'platinum' => ['lapMs' => 1],
        ],
    ];

    expect(GameWeekPromo::officialTargetFrom($ghost, $sim))->toBe([
        'lap_ms' => 89708,
        'sectors_ms' => [38508, 25092, 26108],
        'tiers' => [
            'bronze' => ['lap_ms' => 93300, 'sectors_ms' => [40050, 26100, 27150]],
            'silver' => ['lap_ms' => 89708, 'sectors_ms' => [38508, 25092, 26108]],
            // A bad sector drops the sectors, never the lap.
            'gold' => ['lap_ms' => 87000, 'sectors_ms' => null],
        ],
    ])
        // A ghost without tiers (today's files) is "Сребро only".
        ->and(GameWeekPromo::officialTargetFrom([...$ghost, 'tiers' => null], $sim)['tiers'])->toBeNull()
        ->and(GameWeekPromo::officialTargetFrom([...$ghost, 'tiers' => 'gold'], $sim)['tiers'])->toBeNull()
        ->and(GameWeekPromo::officialTargetFrom([...$ghost, 'tiers' => ['gold' => ['lapMs' => 0], 'bronze' => 'x']], $sim)['tiers'])->toBeNull()
        ->and(GameWeekPromo::officialTargetFrom([...$ghost, 'v' => $sim - 1], $sim))->toBeNull()
        ->and(GameWeekPromo::officialTargetFrom([...$ghost, 'lapMs' => null], $sim))->toBeNull();
});

it('W3.6: класацията на пистата носи Чичо Падок (official) на всеки, и на госта', function () {
    $official = app(GameWeekPromo::class)->officialTarget('red_bull_ring');

    expect($official)->not->toBeNull();

    $this->getJson('/game/leaderboard/red_bull_ring')
        ->assertOk()
        ->assertJsonPath('official.lap_ms', $official['lap_ms'])
        ->assertJsonPath('official.sectors_ms', $official['sectors_ms'])
        ->assertJsonPath('official.tiers', $official['tiers']);
});

it('knows when Formula 2 and Tsolov race on the weekend track', function () {
    $this->travelTo(bakuThursday());
    promoCalendar2026();
    config(['features.tsolov' => true]);

    $season = F2Season::create(['year' => 2026, 'is_current' => true]);
    $baku = F2Race::create([
        'f2_season_id' => $season->id,
        'circuit_jolpica_id' => 'baku',
        'location_name' => 'Baku',
        'country_name' => 'Azerbaijan',
        'round' => 12,
        'slug' => 'baku-2026',
    ]);
    // Production stores placeholder times with time_tbc; only the day matters.
    F2RaceSession::create([
        'f2_race_id' => $baku->id,
        'session_type' => F2SessionType::FeatureRace,
        'date' => '2026-09-25',
        'scheduled_at_utc' => '2026-09-25 20:00:00',
        'time_tbc' => true,
    ]);

    expect(app(GameWeekPromo::class)->current()['tsolov_here'])->toBeTrue();

    // A week early (Thursday 17.09, Madring's three days over) it is not „this weekend" yet.
    $this->travelTo(Carbon::parse('2026-09-17 07:00:00', 'UTC'));
    Cache::flush();

    expect(app(GameWeekPromo::class)->current())
        ->slug->toBe('baku')
        ->this_week->toBeFalse()
        ->tsolov_here->toBeFalse();

    $this->travelTo(bakuThursday());
    config(['features.tsolov' => false]);
    Cache::flush();

    expect(app(GameWeekPromo::class)->current()['tsolov_here'])->toBeFalse();
});

it('does not claim Tsolov is here when F2 races elsewhere', function () {
    $this->travelTo(bakuThursday());
    promoCalendar2026();
    config(['features.tsolov' => true]);

    $season = F2Season::create(['year' => 2026, 'is_current' => true]);
    $losail = F2Race::create([
        'f2_season_id' => $season->id,
        'circuit_jolpica_id' => 'losail',
        'location_name' => 'Lusail',
        'country_name' => 'Qatar',
        'round' => 13,
        'slug' => 'lusail-2026',
    ]);
    F2RaceSession::create([
        'f2_race_id' => $losail->id,
        'session_type' => F2SessionType::SprintRace,
        'date' => '2026-11-27',
        'scheduled_at_utc' => '2026-11-27 21:00:00',
    ]);

    expect(app(GameWeekPromo::class)->current()['tsolov_here'])->toBeFalse();
});

it('describes any game track for the race page and the mails', function () {
    $promo = app(GameWeekPromo::class);

    expect($promo->forTrack('monza', 'race'))->toBe([
        'slug' => 'monza',
        'name' => 'Монца',
        'target_ms' => promoGhostLapMs('monza'),
        'first_time_free' => true,
        'url' => '/game?track=monza&src=race',
        'desktop_hint' => true,
    ])
        ->and($promo->forTrack('madring'))->toBeNull()
        ->and($promo->forTrack(null))->toBeNull();
});

it('builds absolute UTM links for entries from outside the site', function () {
    $url = app(GameWeekPromo::class)->url('baku', ['utm_source' => 'preview', 'utm_medium' => 'email']);

    expect($url)->toStartWith('http')
        ->toEndWith('/game?track=baku&utm_source=preview&utm_medium=email');
});

it('has a Bulgarian short name for every game track', function () {
    $missing = array_diff(array_keys((array) config('game.tracks')), array_keys((array) config('game-track-names-bg')));

    expect($missing)->toBe([]);
});
