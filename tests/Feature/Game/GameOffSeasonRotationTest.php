<?php

declare(strict_types=1);

use App\Models\ChannelPost;
use App\Models\GameLapRecord;
use App\Models\GameWeek;
use App\Models\Race;
use App\Models\Season;
use App\Models\User;
use App\Services\Game\GameWeekPromo;
use App\Services\Game\WeekTrackResolver;
use Database\Seeders\BadgeSeeder;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Queue;
use Inertia\Testing\AssertableInertia as Assert;

/*
 * The off-season rotation (roadmap W1.17). After the finale's week the
 * calendar has no game-track race for about thirteen weeks, and every weekly
 * placement — the weekly board, the lobby pin, the home teaser, the Telegram
 * open/wrap — used to go silent. A rotation week keeps them running: one
 * track per week, Wednesday 00:00 UTC to Wednesday, `this_week` true and no
 * race behind it.
 *
 * Fixtures use the production shape of a race row (races.circuit is the
 * display name, races.jolpica_id the game's track key) and the real end of
 * the 2026 calendar, all in one season as the sync stores it.
 */

beforeEach(function () {
    config(['features.game' => true, 'features.tsolov' => false, 'game.promo.desktop_hint' => true]);
    Queue::fake();
    Cache::flush();
});

/**
 * The last six rounds of 2026 (UTC), optionally with the 2027 opener synced.
 *
 * @return array<string, Race>
 */
function rotationCalendar(bool $withOpener = false): array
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
        ]);
    }

    return $races;
}

function rotationAt(string $utc): void
{
    test()->travelTo(Carbon::parse($utc, 'UTC'));
    Cache::flush();
}

it('keeps the finale for its three days, then opens the first rotation week', function () {
    $calendar = rotationCalendar();
    $resolver = app(WeekTrackResolver::class);

    // Wednesday 09.12, 12:00: Abu Dhabi still holds its week.
    rotationAt('2026-12-09 12:00:00');

    expect($resolver->resolve())
        ->kind->toBe('race')
        ->race_id->toBe($calendar['yas_marina']->id)
        ->this_week->toBeTrue();

    // 13:30: three days after the start, the off-season begins.
    rotationAt('2026-12-09 13:30:00');
    $week = $resolver->resolve();

    expect($week)
        ->kind->toBe('rotation')
        ->slug->toBe(WeekTrackResolver::ROTATION_POOL[0])
        ->race_id->toBeNull()
        ->iso_week->toBe('2026-W50')
        ->this_week->toBeTrue()
        ->and($week['week_start']->toIso8601String())->toBe('2026-12-09T00:00:00+00:00')
        ->and($week['week_end']->toIso8601String())->toBe('2026-12-16T00:00:00+00:00')
        ->and($resolver->slug())->toBe(WeekTrackResolver::ROTATION_POOL[0])
        ->and($resolver->kind())->toBe('rotation');
});

it('walks the rotation pool one track per week, the same on every call', function () {
    rotationCalendar();
    $resolver = app(WeekTrackResolver::class);

    $expected = [
        '2026-12-10 08:00:00' => [0, '2026-W50'],
        '2026-12-15 23:59:00' => [0, '2026-W50'],
        '2026-12-16 00:00:00' => [1, '2026-W51'],
        '2026-12-24 08:00:00' => [2, '2026-W52'],
        // 2026 has 53 ISO weeks; the index counts weeks, not ISO numbers.
        '2026-12-31 08:00:00' => [3, '2026-W53'],
        '2027-01-07 08:00:00' => [4, '2027-W01'],
    ];

    foreach ($expected as $at => [$index, $isoWeek]) {
        rotationAt($at);

        expect($resolver->resolve())
            ->slug->toBe(WeekTrackResolver::ROTATION_POOL[$index])
            ->iso_week->toBe($isoWeek);
    }
});

it('only rotates through tracks the game has, and never through the opener or the night finale', function () {
    $tracks = array_keys((array) config('game.tracks'));

    expect(array_diff(WeekTrackResolver::ROTATION_POOL, $tracks))->toBe([])
        ->and(WeekTrackResolver::ROTATION_POOL)->not->toContain('albert_park')
        ->not->toContain('vegas')
        ->not->toContain('losail')
        ->not->toContain('yas_marina')
        ->and(array_unique(WeekTrackResolver::ROTATION_POOL))->toHaveCount(count(WeekTrackResolver::ROTATION_POOL))
        // About thirteen winter weeks: the pool must not repeat inside one off-season.
        ->and(count(WeekTrackResolver::ROTATION_POOL))->toBeGreaterThanOrEqual(13);
});

it('keeps street circuits out of the first two months of the rotation', function () {
    // Every promo link keeps a phone first-timer on the advertised track, and
    // walls are the hardest first run there.
    $street = ['monaco', 'baku', 'jeddah', 'miami', 'marina_bay', 'vegas', 'albert_park'];

    expect(array_intersect(array_slice(WeekTrackResolver::ROTATION_POOL, 0, 9), $street))->toBe([]);
});

it('keeps rotating while the next season is not in the calendar yet', function () {
    rotationCalendar();

    rotationAt('2027-02-18 08:00:00');

    expect(app(WeekTrackResolver::class)->resolve())
        ->kind->toBe('rotation')
        ->this_week->toBeTrue();
});

it('hands over to the opener on the day its week opens, and cuts the last rotation week there', function () {
    $calendar = rotationCalendar(withOpener: true);
    $resolver = app(WeekTrackResolver::class);

    // The 2027 calendar is synced: the opener is the next game track, but
    // its week is months away — the rotation must win over it.
    rotationAt('2027-01-14 08:00:00');
    expect($resolver->resolve())->kind->toBe('rotation');

    rotationAt('2027-03-02 23:00:00');
    $last = $resolver->resolve();

    expect($last['kind'])->toBe('rotation')
        ->and($last['week_end']->toIso8601String())->toBe('2027-03-03T00:00:00+00:00');

    rotationAt('2027-03-03 00:00:00');

    expect($resolver->resolve())
        ->kind->toBe('race')
        ->slug->toBe('albert_park')
        ->race_id->toBe($calendar['albert_park']->id)
        ->this_week->toBeTrue();
});

it('ends the last rotation week early when the opener is a Saturday race', function () {
    rotationCalendar();
    Race::factory()->create([
        'jolpica_id' => 'albert_park',
        'circuit' => 'Albert Park Grand Prix Circuit',
        'race_datetime_utc' => '2027-03-06 05:00:00',
    ]);

    rotationAt('2027-03-01 08:00:00');

    expect(app(WeekTrackResolver::class)->resolve()['week_end']->toIso8601String())
        ->toBe('2027-03-02T00:00:00+00:00');
});

it('does not rotate in a mid-season break', function () {
    // The 2026 summer break: 28 days between Hungary and Zandvoort.
    $season = Season::factory()->create(['year' => 2026]);
    Race::factory()->create(['season_id' => $season->id, 'jolpica_id' => 'hungaroring', 'circuit' => 'Hungaroring', 'race_datetime_utc' => '2026-07-26 13:00:00']);
    Race::factory()->create(['season_id' => $season->id, 'jolpica_id' => 'zandvoort', 'circuit' => 'Circuit Park Zandvoort', 'race_datetime_utc' => '2026-08-23 13:00:00']);

    rotationAt('2026-08-05 08:00:00');

    expect(app(WeekTrackResolver::class)->resolve())
        ->kind->toBe('race')
        ->slug->toBe('zandvoort')
        ->this_week->toBeFalse()
        ->and(app(WeekTrackResolver::class)->slug())->toBeNull();
});

it('waits for the last race of the season even when its circuit is not in the game', function () {
    rotationCalendar();
    // A hypothetical finale a week later on a circuit the game does not have.
    Race::factory()->create(['jolpica_id' => 'madring', 'circuit' => 'Madring', 'race_datetime_utc' => '2026-12-13 13:00:00']);

    // F1 still races (in Madrid), so this is no off-season.
    rotationAt('2026-12-10 08:00:00');
    expect(app(WeekTrackResolver::class)->resolve())->toBeNull();

    // After Madrid's three days, the first Wednesday opens the rotation.
    rotationAt('2026-12-16 14:00:00');

    expect(app(WeekTrackResolver::class)->resolve())
        ->kind->toBe('rotation')
        ->slug->toBe(WeekTrackResolver::ROTATION_POOL[0])
        ->iso_week->toBe('2026-W51');
});

it('starts the rotation on the first Wednesday after a Saturday finale', function () {
    $season = Season::factory()->create(['year' => 2026]);
    // Saturday 05.12, 04:00 UTC: its week lets go on Tuesday 08.12.
    Race::factory()->create(['season_id' => $season->id, 'jolpica_id' => 'vegas', 'circuit' => 'Las Vegas Strip Street Circuit', 'race_datetime_utc' => '2026-12-05 04:00:00']);

    rotationAt('2026-12-08 12:00:00');
    expect(app(WeekTrackResolver::class)->resolve())->toBeNull();

    rotationAt('2026-12-09 00:00:00');

    expect(app(WeekTrackResolver::class)->resolve())
        ->kind->toBe('rotation')
        ->slug->toBe(WeekTrackResolver::ROTATION_POOL[0])
        ->and(app(WeekTrackResolver::class)->resolve()['week_start']->toIso8601String())->toBe('2026-12-09T00:00:00+00:00');
});

it('keeps a week on the track its game_weeks row pinned', function () {
    rotationCalendar();
    GameWeek::factory()->create([
        'iso_week' => '2026-W50',
        'track_slug' => 'monaco',
        'starts_at' => '2026-12-09 00:00:00',
        'ends_at' => '2026-12-16 00:00:00',
    ]);

    rotationAt('2026-12-10 08:00:00');

    expect(app(WeekTrackResolver::class)->resolve()['slug'])->toBe('monaco');

    // The next week has no row: back to the pool.
    rotationAt('2026-12-17 08:00:00');

    expect(app(WeekTrackResolver::class)->resolve()['slug'])->toBe(WeekTrackResolver::ROTATION_POOL[1]);
});

it('refuses to pin a race week', function () {
    rotationCalendar();
    rotationAt('2026-12-04 08:00:00');

    $resolver = app(WeekTrackResolver::class);

    expect(fn () => $resolver->pin($resolver->resolve()))->toThrow(InvalidArgumentException::class);
});

it('gives the rotation track a weekly board', function () {
    rotationCalendar();
    rotationAt('2026-12-10 08:00:00');
    $slug = WeekTrackResolver::ROTATION_POOL[0];

    $veteran = User::factory()->create(['name' => 'Ветерана']);
    $rookie = User::factory()->create(['name' => 'Новака']);

    // Before the rotation week: all-time only.
    GameLapRecord::factory()->for($veteran)->create([
        'track_slug' => $slug,
        'lap_ms' => 88000,
        'created_at' => Carbon::parse('2026-11-20 10:00:00', 'UTC'),
    ]);
    GameLapRecord::factory()->for($rookie)->create(['track_slug' => $slug, 'lap_ms' => 92000]);

    $this->getJson("/game/leaderboard/{$slug}")
        ->assertOk()
        ->assertJsonPath('top.0.name', 'Ветерана')
        ->assertJsonPath('weekly.0.name', 'Новака')
        ->assertJsonCount(1, 'weekly');

    $this->getJson('/game/leaderboard/yas_marina')->assertJsonPath('weekly', null);
});

it('pins the rotation track first in the lobby', function () {
    rotationCalendar();
    rotationAt('2026-12-10 08:00:00');

    $this->get(route('game'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('weekTrack', WeekTrackResolver::ROTATION_POOL[0]));
});

it('promotes the rotation week without a race or Tsolov behind it', function () {
    config(['features.tsolov' => true]);
    rotationCalendar();
    rotationAt('2026-12-10 08:00:00');
    $slug = WeekTrackResolver::ROTATION_POOL[0];

    $promo = app(GameWeekPromo::class)->current('home');

    expect($promo)
        ->kind->toBe('rotation')
        ->slug->toBe($slug)
        ->race_id->toBeNull()
        ->this_week->toBeTrue()
        ->tsolov_here->toBeFalse()
        ->url->toBe("/game?track={$slug}&src=home")
        ->week_start->toBe('2026-12-09T00:00:00+00:00')
        // The 2027 calendar is not synced yet.
        ->next_track->toBeNull();
});

it('hands the home teaser the rotation kind, so it never claims a race weekend', function () {
    rotationCalendar();
    rotationAt('2026-12-10 08:00:00');

    $this->get(route('home'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('gameTeaser.kind', 'rotation')
            ->where('gameTeaser.this_week', true)
            ->where('gameTeaser.slug', WeekTrackResolver::ROTATION_POOL[0]));
});

it('marks a race week promo as a race', function () {
    rotationCalendar();
    rotationAt('2026-12-03 08:00:00');

    expect(app(GameWeekPromo::class)->current())
        ->kind->toBe('race')
        ->slug->toBe('yas_marina');
});

it('opens the rotation week in the channel once, without claiming a race weekend', function () {
    rotationCalendar();
    // Thursday 10.12, 10:00 Sofia.
    rotationAt('2026-12-10 08:00:00');
    $slug = WeekTrackResolver::ROTATION_POOL[0];
    $name = app(GameWeekPromo::class)->trackName($slug);

    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();
    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    $week = GameWeek::query()->sole();
    $post = ChannelPost::query()->where('kind', 'game_challenge')->sole();

    expect($week)
        ->iso_week->toBe('2026-W50')
        ->kind->toBe('rotation')
        ->track_slug->toBe($slug)
        ->and($post->subject_type)->toBe((new GameWeek)->getMorphClass())
        ->and($post->subject_id)->toBe($week->id)
        ->and($post->body)->toContain("Пистата на седмицата: {$name}")
        ->toContain('Ф1 е в пауза, но при нас всяка седмица има нова писта.')
        ->not->toContain('Този уикенд Ф1 кара тук')
        ->not->toContain('Цолов')
        ->toContain("track={$slug}")
        ->toContain('utm_campaign=game_challenge');

    // The next week is a new subject and a new post.
    rotationAt('2026-12-17 08:00:00');
    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    expect(ChannelPost::query()->where('kind', 'game_challenge')->count())->toBe(2)
        ->and(GameWeek::query()->pluck('track_slug')->all())->toBe(array_slice(WeekTrackResolver::ROTATION_POOL, 0, 2));
});

it('wraps the rotation week with its verified laps and the week badge', function () {
    $this->seed(BadgeSeeder::class);
    rotationCalendar();
    rotationAt('2026-12-10 12:00:00');
    $slug = WeekTrackResolver::ROTATION_POOL[0];

    $ivan = User::factory()->create(['name' => 'Иван Петров']);
    GameLapRecord::factory()->for($ivan)->create(['track_slug' => $slug, 'lap_ms' => 91204, 'verify_status' => 'verified']);

    // Monday 14.12, 10:00 Sofia: still the same rotation week.
    rotationAt('2026-12-14 08:00:00');
    $this->artisan('game:weekly-channel', ['--mode' => 'wrap'])->assertSuccessful();

    $post = ChannelPost::query()->where('kind', 'game_results')->sole();

    expect($post->subject_id)->toBe(GameWeek::query()->where('iso_week', '2026-W50')->value('id'))
        ->and($post->body)->toContain('🥇 Иван П. — <b>1:31.204</b>')
        ->not->toContain('Петров')
        ->and($ivan->badges()->pluck('slug'))->toContain('game-week-winner');
});

it('keeps the race week posts keyed by their race', function () {
    $calendar = rotationCalendar();
    // Thursday 03.12: Abu Dhabi's week.
    rotationAt('2026-12-03 08:00:00');

    $this->artisan('game:weekly-channel', ['--mode' => 'open'])->assertSuccessful();

    $post = ChannelPost::query()->where('kind', 'game_challenge')->sole();

    expect($post->subject_type)->toBe($calendar['yas_marina']->getMorphClass())
        ->and($post->subject_id)->toBe($calendar['yas_marina']->id)
        ->and($post->body)->toContain('Този уикенд Ф1 кара тук')
        ->and(GameWeek::query()->count())->toBe(0);
});
