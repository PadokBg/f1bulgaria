<?php

declare(strict_types=1);

use App\Enums\F2SessionType;
use App\Models\Badge;
use App\Models\ChannelPost;
use App\Models\F2Race;
use App\Models\F2RaceSession;
use App\Models\F2Season;
use App\Models\GameLapRecord;
use App\Models\GameRaceRecord;
use App\Models\Race;
use App\Models\User;
use App\Services\Badges\BadgeService;
use App\Services\Game\GameWeekPromo;
use App\Services\Game\WeekTrackResolver;
use App\Services\Telegram\Formatters\GameChallengeFormatter;
use App\Support\LapTime;
use Database\Seeders\BadgeSeeder;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Queue;

/*
 * The weekly game challenge in the Telegram channel and the resolver behind
 * every "track of the weekend" placement. Fixtures use the REAL production
 * shape of a race row: races.circuit is the display name („Baku City
 * Circuit"), races.jolpica_id is the circuit id the game keys its tracks on.
 * Tests that stored the slug in `circuit` hid a resolver that returned null
 * in production from launch.
 */

beforeEach(function () {
    config(['features.game' => true]);
    Queue::fake();
    Cache::flush();
});

/**
 * The 2026 calendar around the fix, as production holds it (times in UTC).
 * Baku is a Saturday race; Madring is not in the game.
 */
function autumnCalendar2026(): array
{
    return [
        'madring' => Race::factory()->create(['jolpica_id' => 'madring', 'circuit' => 'Madring', 'race_datetime_utc' => '2026-09-13 13:00:00']),
        'baku' => Race::factory()->create(['jolpica_id' => 'baku', 'circuit' => 'Baku City Circuit', 'race_datetime_utc' => '2026-09-26 11:00:00']),
        'marina_bay' => Race::factory()->create(['jolpica_id' => 'marina_bay', 'circuit' => 'Marina Bay Street Circuit', 'race_datetime_utc' => '2026-10-11 12:00:00']),
        'americas' => Race::factory()->create(['jolpica_id' => 'americas', 'circuit' => 'Circuit of the Americas', 'race_datetime_utc' => '2026-10-25 20:00:00']),
    ];
}

function weeklyChannelPost(string $kind, Race $race): ?ChannelPost
{
    return ChannelPost::query()
        ->where('kind', $kind)
        ->where('subject_id', $race->id)
        ->first();
}

it('resolves the weekend track by the Jolpica circuit id, not the display name', function (string $circuit, string $jolpicaId) {
    $race = Race::factory()->create([
        'jolpica_id' => $jolpicaId,
        'circuit' => $circuit,
        'race_datetime_utc' => now()->addDays(2),
    ]);

    $week = app(WeekTrackResolver::class)->resolve();

    expect($week)->not->toBeNull()
        ->and($week['slug'])->toBe($jolpicaId)
        ->and($week['race_id'])->toBe($race->id);
})->with([
    'Baku' => ['Baku City Circuit', 'baku'],
    'Singapore' => ['Marina Bay Street Circuit', 'marina_bay'],
    'Austin' => ['Circuit of the Americas', 'americas'],
    'Monza' => ['Autodromo Nazionale di Monza', 'monza'],
    'Red Bull Ring' => ['Red Bull Ring', 'red_bull_ring'],
    'Mexico City' => ['Autódromo Hermanos Rodríguez', 'rodriguez'],
]);

it('skips a calendar race whose track is not in the game', function () {
    $this->travelTo(Carbon::parse('2026-09-10 07:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $week = app(WeekTrackResolver::class)->resolve();

    // Madring week: the resolver looks past it to the next game track.
    expect($week['slug'])->toBe('baku')
        ->and($week['race_id'])->toBe($calendar['baku']->id);
});

it('tells the race week apart from a gap week', function () {
    $calendar = autumnCalendar2026();
    $resolver = app(WeekTrackResolver::class);

    // Thursday 01.10: the resolver already points at Singapore, ten days out.
    $this->travelTo(Carbon::parse('2026-10-01 07:00:00', 'UTC'));
    Cache::flush();

    expect($resolver->resolve())
        ->slug->toBe('marina_bay')
        ->this_week->toBeFalse()
        // /game pins slug() first with a „Уикендът" badge — not yet.
        ->and($resolver->slug())->toBeNull();

    // Half an hour before Singapore's week opens (07.10, 00:00 UTC)...
    $this->travelTo(Carbon::parse('2026-10-06 23:30:00', 'UTC'));
    Cache::flush();

    expect($resolver->resolve()['this_week'])->toBeFalse();

    // ...and ten minutes after: still the same hour-long cache entry, so the
    // flag must be computed per call rather than cached with the race.
    $this->travelTo(Carbon::parse('2026-10-07 00:10:00', 'UTC'));

    expect($resolver->resolve())
        ->race_id->toBe($calendar['marina_bay']->id)
        ->this_week->toBeTrue()
        ->and($resolver->slug())->toBe('marina_bay');
});

it('has a game track for every 2026 round except Madring', function () {
    // Production calendar, 23.09.2026 (races.jolpica_id). A round missing
    // here means its race week gets no teaser, channel post or weekly board.
    $calendar2026 = [
        'albert_park', 'shanghai', 'suzuka', 'miami', 'villeneuve', 'monaco',
        'catalunya', 'red_bull_ring', 'silverstone', 'spa', 'hungaroring',
        'zandvoort', 'monza', 'madring', 'baku', 'marina_bay', 'americas',
        'rodriguez', 'interlagos', 'vegas', 'losail', 'yas_marina',
    ];

    $missing = array_values(array_diff($calendar2026, array_keys((array) config('game.tracks'))));

    expect($missing)->toBe(['madring']);
});

it('opens the Baku challenge on the Thursday of its week', function () {
    // Thursday 24.09.2026, 10:00 Sofia.
    $this->travelTo(Carbon::parse('2026-09-24 07:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    $post = weeklyChannelPost('game_challenge', $calendar['baku']);

    expect($post)->not->toBeNull()
        ->and($post->body)->toContain('Пистата на седмицата: Баку')
        ->not->toContain('Baku City Circuit')
        ->toContain('<a href="http')
        ->toContain('track=baku')
        ->toContain('utm_source=telegram')
        ->toContain('utm_campaign=game_challenge')
        ->toContain('>Карай в Падок →</a>')
        ->toContain('най-добре на компютър')
        // No Formula 2 round on this calendar: no Tsolov line.
        ->not->toContain('Цолов')
        // The URL lives only inside href, never as a bare line of text.
        ->and(strip_tags($post->body))->not->toContain('utm_');
});

it('names Tsolov in the challenge when Formula 2 races on the same track that weekend', function () {
    config(['features.tsolov' => true]);
    // Thursday 24.09.2026, 10:00 Sofia: Baku's week, and F2 round 12 is in Baku too.
    $this->travelTo(Carbon::parse('2026-09-24 07:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $season = F2Season::create(['year' => 2026, 'is_current' => true]);
    $bakuF2 = F2Race::create([
        'f2_season_id' => $season->id,
        'circuit_jolpica_id' => 'baku',
        'location_name' => 'Baku',
        'country_name' => 'Azerbaijan',
        'round' => 12,
        'slug' => 'baku-2026',
    ]);
    F2RaceSession::create([
        'f2_race_id' => $bakuF2->id,
        'session_type' => F2SessionType::FeatureRace,
        'date' => '2026-09-26',
        'scheduled_at_utc' => '2026-09-26 08:00:00',
        'time_tbc' => true,
    ]);

    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    $lines = explode("\n", weeklyChannelPost('game_challenge', $calendar['baku'])->body);

    // Right under the race line, before the call to drive.
    expect($lines[2])->toBe('Този уикенд Ф1 кара тук — а ти колко бързо можеш?')
        ->and($lines[3])->toBe('Тук кара и Никола Цолов — във Формула 2 🇧🇬')
        ->and($lines[4])->toBe('Запиши обиколка в играта и влез в седмичната класация.');
});

it('leaves Tsolov out of the challenge when Formula 2 races elsewhere', function () {
    config(['features.tsolov' => true]);
    $this->travelTo(Carbon::parse('2026-09-24 07:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $season = F2Season::create(['year' => 2026, 'is_current' => true]);
    $monzaF2 = F2Race::create([
        'f2_season_id' => $season->id,
        'circuit_jolpica_id' => 'monza',
        'location_name' => 'Monza',
        'country_name' => 'Italy',
        'round' => 11,
        'slug' => 'monza-2026',
    ]);
    F2RaceSession::create([
        'f2_race_id' => $monzaF2->id,
        'session_type' => F2SessionType::SprintRace,
        'date' => '2026-09-26',
        'scheduled_at_utc' => '2026-09-26 08:00:00',
    ]);

    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    expect(weeklyChannelPost('game_challenge', $calendar['baku'])->body)->not->toContain('Цолов');
});

it('drops the desktop hint once it is switched off', function () {
    config(['game.promo.desktop_hint' => false]);
    $this->travelTo(Carbon::parse('2026-09-24 07:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    expect(weeklyChannelPost('game_challenge', $calendar['baku'])->body)->not->toContain('компютър');
});

it('does not open the next race early in a gap week, so its own week still posts', function () {
    $calendar = autumnCalendar2026();

    // Thursday 01.10: Baku is over, Singapore is ten days away.
    $this->travelTo(Carbon::parse('2026-10-01 07:00:00', 'UTC'));
    Cache::flush();
    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    expect(ChannelPost::query()->where('kind', 'game_challenge')->count())->toBe(0);

    // Thursday 08.10: Singapore's week.
    $this->travelTo(Carbon::parse('2026-10-08 07:00:00', 'UTC'));
    Cache::flush();
    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    expect(weeklyChannelPost('game_challenge', $calendar['marina_bay']))->not->toBeNull()
        ->and(ChannelPost::query()->where('kind', 'game_challenge')->count())->toBe(1);
});

it('does not open a challenge once the race has started', function () {
    // Sunday after the Saturday Baku race: the resolver still holds Baku
    // for three days, but „this weekend F1 races here" is no longer true.
    $this->travelTo(Carbon::parse('2026-09-27 07:00:00', 'UTC'));
    autumnCalendar2026();

    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    expect(ChannelPost::query()->where('kind', 'game_challenge')->count())->toBe(0);
});

it('posts only short names in the public results', function () {
    $this->seed(BadgeSeeder::class);
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $ivan = User::factory()->create(['name' => 'Иван Петров']);
    $maria = User::factory()->create(['name' => '  Мария   Иванова-Стоянова ']);
    $solo = User::factory()->create(['name' => 'Шумахера']);

    GameLapRecord::factory()->for($ivan)->create(['track_slug' => 'baku', 'lap_ms' => 171204, 'verify_status' => 'verified']);
    GameLapRecord::factory()->for($maria)->create(['track_slug' => 'baku', 'lap_ms' => 172000, 'verify_status' => 'verified']);
    GameLapRecord::factory()->for($solo)->create(['track_slug' => 'baku', 'lap_ms' => 175000, 'verify_status' => 'verified']);

    // Monday 28.09, 10:00 Sofia.
    $this->travelTo(Carbon::parse('2026-09-28 07:00:00', 'UTC'));
    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    $body = weeklyChannelPost('game_results', $calendar['baku'])->body;

    expect($body)->toContain('резултати от Баку')
        ->toContain('Иван П.')
        ->toContain('Мария И.')
        ->toContain('Шумахера')
        ->toContain('2:51.204')
        ->toContain('utm_campaign=game_results')
        ->toContain('>Бий времената им →</a>')
        ->not->toContain('Петров')
        ->not->toContain('Стоянова')
        ->and(strip_tags($body))->not->toContain('http');
});

it('links the results to a duel with the winner when the winner has a ghost', function () {
    $this->seed(BadgeSeeder::class);
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $ivan = User::factory()->create(['name' => 'Иван Петров']);
    GameLapRecord::factory()->for($ivan)->create(['track_slug' => 'baku', 'lap_ms' => 171204, 'ghost_frames' => 'AAAA', 'verify_status' => 'verified']);

    $this->travelTo(Carbon::parse('2026-09-28 07:00:00', 'UTC'));
    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    expect(weeklyChannelPost('game_results', $calendar['baku'])->body)
        ->toContain("rival={$ivan->id}")
        ->toContain('utm_campaign=game_results')
        ->toContain('>Дуел срещу победителя →</a>');
});

it('keeps an admin lap on the board but gives the week badge to the fastest member', function () {
    $this->seed(BadgeSeeder::class);
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $admin = User::factory()->create(['name' => 'Йордан Йорданов', 'is_admin' => true]);
    $member = User::factory()->create(['name' => 'Иван Петров']);

    GameLapRecord::factory()->for($admin)->create(['track_slug' => 'baku', 'lap_ms' => 165000, 'verify_status' => 'verified']);
    GameLapRecord::factory()->for($member)->create(['track_slug' => 'baku', 'lap_ms' => 171204, 'verify_status' => 'verified']);

    $this->travelTo(Carbon::parse('2026-09-28 07:00:00', 'UTC'));
    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    expect(weeklyChannelPost('game_results', $calendar['baku'])->body)->toContain('🥇 Йордан Й.')
        ->and($admin->badges()->pluck('slug'))->not->toContain('game-week-winner')
        ->and($member->badges()->pluck('slug'))->toContain('game-week-winner');
});

it('leaves the race line out of a solo-only week, even when an older race holds the record', function () {
    $this->seed(BadgeSeeder::class);
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $ivan = User::factory()->create(['name' => 'Иван Петров']);
    $veteran = User::factory()->create(['name' => 'Стефан Стоянов']);

    GameLapRecord::factory()->for($ivan)->create(['track_slug' => 'baku', 'lap_ms' => 171204, 'verify_status' => 'verified']);
    // Before the week opened (22.09): the promo shows it as the all-time
    // record, but a weekly results post must not.
    GameRaceRecord::factory()->for($veteran)->create([
        'track_slug' => 'baku',
        'total_ms' => 500000,
        'created_at' => Carbon::parse('2026-09-01 10:00:00', 'UTC'),
    ]);

    $this->travelTo(Carbon::parse('2026-09-28 07:00:00', 'UTC'));
    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    expect(weeklyChannelPost('game_results', $calendar['baku'])->body)
        ->toContain('🥇 Иван П. — <b>2:51.204</b>')
        ->not->toContain('🏁')
        ->not->toContain('Стефан')
        ->and($ivan->badges()->pluck('slug'))->toContain('game-week-winner');
});

it('posts the weekly race winner when nobody drove a solo lap', function () {
    $this->seed(BadgeSeeder::class);
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $racer = User::factory()->create(['name' => 'Георги Димитров']);
    GameRaceRecord::factory()->for($racer)->create(['track_slug' => 'baku', 'total_ms' => 512345]);

    $this->travelTo(Carbon::parse('2026-09-28 07:00:00', 'UTC'));
    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    $body = weeklyChannelPost('game_results', $calendar['baku'])?->body;

    // The factory race is today's board, Шампион · 3 laps, and the line names it.
    expect($body)->not->toBeNull()
        ->toContain('резултати от Баку')
        ->toContain('🏁 Състезание (Шампион, 3 обиколки): Георги Д. — <b>8:32.345</b>')
        ->not->toContain('🥇')
        ->not->toContain('Димитров')
        ->toContain('utm_source=telegram')
        ->toContain('utm_medium=social')
        ->toContain('utm_campaign=game_results')
        ->toContain('>Бий времето →</a>')
        ->and(strip_tags($body))->not->toContain('http')
        // The badge rewards the solo challenge the Thursday post invites to.
        ->and($racer->badges()->pluck('slug'))->not->toContain('game-week-winner');
});

it('puts the race winner on its own line below the solo top 3', function () {
    $this->seed(BadgeSeeder::class);
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $ivan = User::factory()->create(['name' => 'Иван Петров']);
    $maria = User::factory()->create(['name' => 'Мария Иванова-Стоянова']);
    $racer = User::factory()->create(['name' => 'Георги Димитров']);

    GameLapRecord::factory()->for($ivan)->create(['track_slug' => 'baku', 'lap_ms' => 171204, 'verify_status' => 'verified']);
    GameLapRecord::factory()->for($maria)->create(['track_slug' => 'baku', 'lap_ms' => 172000, 'verify_status' => 'verified']);
    GameRaceRecord::factory()->for($racer)->create(['track_slug' => 'baku', 'total_ms' => 512345]);

    $this->travelTo(Carbon::parse('2026-09-28 07:00:00', 'UTC'));
    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    $body = weeklyChannelPost('game_results', $calendar['baku'])->body;

    // One lap and three laps never share a ranking: a blank line between them.
    expect($body)->toContain("🥈 Мария И. — <b>2:52.000</b>\n\n🏁 Състезание (")
        ->toContain('Георги Д. — <b>8:32.345</b>')
        ->toContain('>Бий времената им →</a>')
        ->not->toContain('Димитров')
        ->and(mb_strpos($body, '🥇'))->toBeLessThan(mb_strpos($body, '🏁'))
        ->and($ivan->badges()->pluck('slug'))->toContain('game-week-winner')
        ->and($racer->badges()->pluck('slug'))->not->toContain('game-week-winner');
});

it('posts nothing when nobody drove or raced this week', function () {
    $this->seed(BadgeSeeder::class);
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
    autumnCalendar2026();

    // Only all-time records from before the week: the promo would still show
    // them, but they are not this week's results.
    $veteran = User::factory()->create(['name' => 'Стефан Стоянов']);
    GameLapRecord::factory()->for($veteran)->create([
        'track_slug' => 'baku',
        'lap_ms' => 170000,
        'verify_status' => 'verified',
        'created_at' => Carbon::parse('2026-09-01 10:00:00', 'UTC'),
    ]);
    GameRaceRecord::factory()->for($veteran)->create([
        'track_slug' => 'baku',
        'total_ms' => 500000,
        'created_at' => Carbon::parse('2026-09-01 10:00:00', 'UTC'),
    ]);

    $this->travelTo(Carbon::parse('2026-09-28 07:00:00', 'UTC'));
    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    expect(ChannelPost::query()->where('kind', 'game_results')->count())->toBe(0)
        ->and($veteran->badges()->pluck('slug'))->not->toContain('game-week-winner');
});

it('awards the badge and posts only laps and races the replay has verified', function () {
    $this->seed(BadgeSeeder::class);
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    // Faster, but still waiting for the queue worker or failed in Node: a
    // permanent badge and a public post cannot be taken back, so they wait.
    $pending = User::factory()->create(['name' => 'Петър Пендингов']);
    $failed = User::factory()->create(['name' => 'Емил Еров']);
    $honest = User::factory()->create(['name' => 'Иван Петров']);
    $racerPending = User::factory()->create(['name' => 'Борис Бързов']);
    $racer = User::factory()->create(['name' => 'Георги Димитров']);

    GameLapRecord::factory()->for($pending)->create(['track_slug' => 'baku', 'lap_ms' => 150000, 'verify_status' => 'pending']);
    GameLapRecord::factory()->for($failed)->create(['track_slug' => 'baku', 'lap_ms' => 155000, 'verify_status' => 'error']);
    GameLapRecord::factory()->for($honest)->create(['track_slug' => 'baku', 'lap_ms' => 171204, 'verify_status' => 'verified']);
    GameRaceRecord::factory()->for($racerPending)->create(['track_slug' => 'baku', 'total_ms' => 400000, 'verify_status' => 'pending']);
    GameRaceRecord::factory()->for($racer)->create(['track_slug' => 'baku', 'total_ms' => 512345]);

    $this->travelTo(Carbon::parse('2026-09-28 07:00:00', 'UTC'));
    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    expect(weeklyChannelPost('game_results', $calendar['baku'])->body)
        ->toContain('🥇 Иван П. — <b>2:51.204</b>')
        ->toContain('Георги Д. — <b>8:32.345</b>')
        ->not->toContain('Петър')
        ->not->toContain('Емил')
        ->not->toContain('Борис')
        ->and($honest->badges()->pluck('slug'))->toContain('game-week-winner')
        ->and($pending->badges()->pluck('slug'))->not->toContain('game-week-winner')
        ->and($failed->badges()->pluck('slug'))->not->toContain('game-week-winner');
});

it('waits for the review: a flagged lap is on the board but neither wins the week nor gets the badge', function () {
    $this->seed(BadgeSeeder::class);
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $flagged = User::factory()->create(['name' => 'Бот Ботев']);
    $honest = User::factory()->create(['name' => 'Иван Петров']);

    GameLapRecord::factory()->for($flagged)->inReview('fast_bot')->create(['track_slug' => 'baku', 'lap_ms' => 140000]);
    GameLapRecord::factory()->for($honest)->verified()->create(['track_slug' => 'baku', 'lap_ms' => 171204]);

    // The site board shows the flagged lap at once (D7-5: no blocking moderator).
    $this->getJson('/game/leaderboard/baku')->assertJsonPath('top.0.name', 'Бот Б.');

    $this->travelTo(Carbon::parse('2026-09-28 07:00:00', 'UTC'));
    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    expect(weeklyChannelPost('game_results', $calendar['baku'])->body)
        ->toContain('🥇 Иван П. — <b>2:51.204</b>')
        ->not->toContain('Бот')
        ->and($honest->badges()->pluck('slug'))->toContain('game-week-winner')
        ->and($flagged->badges()->pluck('slug'))->not->toContain('game-week-winner');
});

it('names the board of the week’s race and takes it from the hardest board with a verified race', function () {
    $this->seed(BadgeSeeder::class);
    $this->travelTo(Carbon::parse('2026-09-24 12:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $sprinter = User::factory()->create(['name' => 'Мария Новакова']);
    $pending = User::factory()->create(['name' => 'Борис Бързов']);

    // A verified Новак sprint, and a Шампион race still waiting for the
    // replay: the harder board cannot hide the verified one.
    GameRaceRecord::factory()->for($sprinter)->board('novak', 1)->create(['track_slug' => 'baku', 'total_ms' => 112345]);
    GameRaceRecord::factory()->for($pending)->create(['track_slug' => 'baku', 'total_ms' => 400000, 'verify_status' => 'pending']);

    $this->travelTo(Carbon::parse('2026-09-28 07:00:00', 'UTC'));
    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    expect(weeklyChannelPost('game_results', $calendar['baku'])->body)
        ->toContain('🏁 Състезание (Новак, 1 обиколка): Мария Н. — <b>1:52.345</b>')
        ->not->toContain('Борис');
});

it('names Чичо Падок as the owner of the target time in the challenge', function () {
    $this->travelTo(Carbon::parse('2026-09-24 07:00:00', 'UTC'));
    $calendar = autumnCalendar2026();

    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    // The number keeps the „Цел“ label every placement uses; the name says
    // whose time it is (W3.6, owner answer D7-4).
    $target = app(GameWeekPromo::class)->targetMs('baku');

    expect($target)->not->toBeNull()
        ->and(weeklyChannelPost('game_challenge', $calendar['baku'])->body)
        ->toContain('⏱ Цел: <b>'.LapTime::format($target).'</b> — времето на Чичо Падок.');

    // No target for this simulation, no line.
    expect(app(GameChallengeFormatter::class)->challenge('Мадрид', 'madring'))->not->toContain('Цел');
});

it('renames the official-ghost badge to Чичо Падок through the definitions sync', function () {
    // No seeder: the rows come from the migrations, exactly as on production
    // (2026_11_04 sync_badge_definitions_for_chicho_padok). The slug stays,
    // so badges already held keep their row.
    expect(Badge::query()->where('slug', 'game-beat-official')->value('name'))->toBe('По-бърз от Чичо Падок')
        ->and(Badge::query()->where('slug', 'game-beat-official')->value('description'))->toContain('Чичо Падок')
        ->and(BadgeService::DEFINITIONS['game-beat-official']['name'])->toBe('По-бърз от Чичо Падок');
});
