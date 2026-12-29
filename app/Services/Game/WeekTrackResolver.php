<?php

declare(strict_types=1);

namespace App\Services\Game;

use App\Models\GameWeek;
use App\Models\Race;
use Carbon\WeekDay;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use InvalidArgumentException;

/**
 * „Пистата на уикенда": най-близкото състезание от календара, чиято писта я
 * има в играта — кара се там, където Ф1 кара тази седмица. До 3 дни след
 * старта неделя вечер още „брои" за уикенда.
 *
 * Изнесено от GameController, защото го ползват и класацията (седмичният
 * прозорец), и тийзърът на началната страница, и каналните постове.
 *
 * The game's track keys are Jolpica circuit ids („baku", „marina_bay"), so
 * the match is on races.jolpica_id. races.circuit holds the display name
 * („Baku City Circuit") and never equals a slug — matching on it made this
 * resolver return null in production from launch, which silently switched
 * off every weekly placement built on it (teaser, channel posts, weekly tab).
 *
 * The off-season has no race to follow, so it gets a ROTATION week instead
 * (kind 'rotation'): one track per week from ROTATION_POOL, from the end of
 * the finale's week until the next season's opener opens its own week. A
 * rotation week is always `this_week`, so every placement gated on it — the
 * weekly board, the lobby pin, the teaser, the Telegram open/wrap — keeps
 * working through the winter. It has no race: `race_id` is null, and any copy
 * that says „F1 races here this weekend" must check `kind` first.
 */
class WeekTrackResolver
{
    public const KIND_RACE = 'race';

    public const KIND_ROTATION = GameWeek::KIND_ROTATION;

    /**
     * Days before the race (start of that day) when the weekly challenge
     * opens. Public because the mails rank the same week for their own race.
     */
    public const WEEK_LEAD_DAYS = 4;

    /** Days after its start that a race still holds the week (the Monday wrap reads it). */
    public const WEEK_TAIL_DAYS = 3;

    /**
     * Two consecutive calendar races at least this far apart have the
     * off-season between them. The longest mid-season break in 2018–2026 was
     * 35 days (2026, after two cancelled rounds; usually the 28-day summer
     * break); the winter break is about thirteen weeks.
     */
    public const OFF_SEASON_MIN_GAP_DAYS = 42;

    /**
     * The off-season order: the first rotation week after the finale features
     * the first track. Imola, Bahrain and Jeddah have no 2026 race, so this is
     * their only weekly challenge. Day circuits lead because most players are
     * on phones, where the night look is weakest. Street circuits come late
     * (Monaco in week 10): every promo link keeps a first-timer on the
     * advertised track, and walls are the hardest first run on a phone. The
     * usual opener (Albert Park), Singapore and the closing night trio (Las
     * Vegas, Losail, Yas Marina) are left out: the rotation must neither
     * pre-empt the opener nor repeat the weeks just raced. Tracks missing
     * from config('game.tracks') are skipped.
     *
     * @var list<string>
     */
    public const ROTATION_POOL = [
        'imola', 'spa', 'suzuka', 'monza', 'silverstone', 'interlagos', 'red_bull_ring',
        'bahrain', 'zandvoort', 'monaco', 'hungaroring', 'villeneuve',
        'jeddah', 'catalunya', 'baku', 'americas', 'rodriguez', 'shanghai', 'miami',
    ];

    /** v4: the cache holds the off-season facts next to the race. */
    private const CACHE_KEY = 'game.week-track.v4';

    private const PIN_CACHE_PREFIX = 'game.week-track.pin.';

    /**
     * The week's track: the next game-track race, kept for three days after
     * its start, or a rotation track in the off-season.
     *
     * In a mid-season gap week (no race, or a race whose circuit is not in the
     * game) this already returns the FOLLOWING game track, up to about two
     * weeks ahead. `this_week` tells the two apart: true once the race's week
     * has opened. Anything that says „this weekend" must check it; a "what is
     * next" placement can ignore it.
     *
     * Rotation weeks run Wednesday 00:00 UTC to the next Wednesday, the same
     * day a Sunday race's week opens, so the Thursday open post and the Monday
     * wrap land inside one week exactly as they do for a race.
     *
     * @return array{
     *     kind: 'race'|'rotation',
     *     slug: string,
     *     race_id: int|null,
     *     iso_week: string|null,
     *     week_start: Carbon,
     *     week_end: Carbon,
     *     this_week: bool,
     * }|null
     */
    public function resolve(): ?array
    {
        $slugs = array_map('strval', array_keys((array) config('game.tracks', [])));

        if ($slugs === []) {
            return null;
        }

        $calendar = Cache::remember(self::CACHE_KEY, now()->addHour(), fn (): array => $this->calendar($slugs));

        // Everything time-dependent is computed per call: the hour-long cache
        // must not hold a stale answer across the moment a week opens.
        $now = Carbon::now();
        $race = $calendar['race'] === null ? null : $this->raceWeek($calendar['race'], $now);

        if ($race !== null && $race['this_week']) {
            return $race;
        }

        return $this->rotationWeek($calendar, $slugs, $now) ?? $race;
    }

    /**
     * Само slug-ът — колкото ползва подредбата на картите в играта.
     *
     * null outside the week itself: the game pins this track first with a
     * „Уикендът" badge, which is false for a race still ten days away.
     */
    public function slug(): ?string
    {
        $week = $this->resolve();

        return $week !== null && $week['this_week'] ? $week['slug'] : null;
    }

    /**
     * 'race' or 'rotation' for the track slug() names, null when it names
     * none. The lobby's badge reads it: a rotation week is not „Уикендът".
     */
    public function kind(): ?string
    {
        $week = $this->resolve();

        return $week !== null && $week['this_week'] ? $week['kind'] : null;
    }

    /**
     * The game_weeks row of a rotation week, created on first use. It is the
     * ChannelQueue subject of that week's posts, and it pins the week's
     * track: once a week has been announced, a later change to ROTATION_POOL
     * cannot move it.
     *
     * @param  array{kind: string, slug: string, iso_week: string|null, week_start: Carbon, week_end: Carbon}  $week
     *
     * @throws InvalidArgumentException for a race week, which is keyed by its Race
     */
    public function pin(array $week): GameWeek
    {
        if ($week['kind'] !== self::KIND_ROTATION || $week['iso_week'] === null) {
            throw new InvalidArgumentException('Only a rotation week has a game_weeks row.');
        }

        $row = GameWeek::query()->firstOrCreate(['iso_week' => $week['iso_week']], [
            'kind' => $week['kind'],
            'track_slug' => $week['slug'],
            'starts_at' => $week['week_start'],
            'ends_at' => $week['week_end'],
        ]);

        Cache::forget(self::PIN_CACHE_PREFIX.$week['iso_week']);

        return $row;
    }

    /**
     * The database facts behind every answer, cached together.
     *
     * The off-season facts use races on ANY circuit: F1 racing at a track
     * the game does not have is still not the off-season.
     *
     * @param  list<string>  $slugs
     * @return array{race: array{slug: string, race_id: int, starts_at: string}|null, last_race_at: string|null, next_race_at: string|null}
     */
    private function calendar(array $slugs): array
    {
        $now = Carbon::now();

        /** @var Race|null $race */
        $race = Race::query()
            ->whereIn('jolpica_id', $slugs)
            ->where('race_datetime_utc', '>=', $now->copy()->subDays(self::WEEK_TAIL_DAYS))
            ->orderBy('race_datetime_utc')
            ->first();

        $lastRaceAt = Race::query()->where('race_datetime_utc', '<=', $now)->max('race_datetime_utc');
        $nextRaceAt = Race::query()->where('race_datetime_utc', '>', $now)->min('race_datetime_utc');

        return [
            'race' => $race === null ? null : [
                'slug' => (string) $race->jolpica_id,
                'race_id' => $race->id,
                'starts_at' => $race->race_datetime_utc->toIso8601String(),
            ],
            'last_race_at' => $lastRaceAt === null ? null : Carbon::parse($lastRaceAt, 'UTC')->toIso8601String(),
            'next_race_at' => $nextRaceAt === null ? null : Carbon::parse($nextRaceAt, 'UTC')->toIso8601String(),
        ];
    }

    /**
     * @param  array{slug: string, race_id: int, starts_at: string}  $race
     * @return array{kind: 'race', slug: string, race_id: int, iso_week: null, week_start: Carbon, week_end: Carbon, this_week: bool}
     */
    private function raceWeek(array $race, Carbon $now): array
    {
        $startsAt = Carbon::parse($race['starts_at']);
        // Седмицата тръгва четири дни преди състезанието — покрива и
        // съботните спринтове.
        $weekStart = $startsAt->copy()->subDays(self::WEEK_LEAD_DAYS)->startOfDay();

        return [
            'kind' => self::KIND_RACE,
            'slug' => $race['slug'],
            'race_id' => $race['race_id'],
            'iso_week' => null,
            'week_start' => $weekStart,
            'week_end' => $startsAt->copy()->addDays(self::WEEK_TAIL_DAYS),
            'this_week' => $now->greaterThanOrEqualTo($weekStart),
        ];
    }

    /**
     * The rotation week `now` falls in, or null outside the off-season.
     *
     * The off-season starts once the season's last race has held its week
     * (three days after it) and no race follows within OFF_SEASON_MIN_GAP_DAYS;
     * its first rotation week opens on the first Wednesday from then on. It
     * ends when the next race's week opens. An unsynced next season (no race
     * at all ahead) keeps the rotation going rather than going silent.
     * The track is picked by the number of whole weeks since the first
     * rotation week, so every rotation starts at the top of ROTATION_POOL and
     * any server, any day, picks the same track for the same week.
     *
     * @param  array{last_race_at: string|null, next_race_at: string|null}  $calendar
     * @param  list<string>  $slugs
     * @return array{kind: 'rotation', slug: string, race_id: null, iso_week: string, week_start: Carbon, week_end: Carbon, this_week: true}|null
     */
    private function rotationWeek(array $calendar, array $slugs, Carbon $now): ?array
    {
        if ($calendar['last_race_at'] === null) {
            return null;
        }

        $lastRaceAt = Carbon::parse($calendar['last_race_at']);
        $offSeasonFrom = $lastRaceAt->copy()->addDays(self::WEEK_TAIL_DAYS);

        // The first Wednesday on or after the day the finale lets go of its
        // week. After a Saturday finale that leaves a few quiet hours rather
        // than a first rotation week that began inside the race's own week.
        $firstWeekStart = $offSeasonFrom->copy()->utc()->startOfDay();

        if (! $firstWeekStart->isWednesday()) {
            // next() takes the day number, not the WeekDay enum.
            $firstWeekStart = $firstWeekStart->next(WeekDay::Wednesday->value);
        }

        if ($now->lessThan($offSeasonFrom) || $now->lessThan($firstWeekStart)) {
            return null;
        }

        $nextWeekStart = null;

        if ($calendar['next_race_at'] !== null) {
            $nextRaceAt = Carbon::parse($calendar['next_race_at']);
            $nextWeekStart = $nextRaceAt->copy()->subDays(self::WEEK_LEAD_DAYS)->startOfDay();

            $isMidSeasonGap = $nextRaceAt->lessThan($lastRaceAt->copy()->addDays(self::OFF_SEASON_MIN_GAP_DAYS));

            if ($isMidSeasonGap || $now->greaterThanOrEqualTo($nextWeekStart)) {
                return null;
            }
        }

        $pool = array_values(array_intersect(self::ROTATION_POOL, $slugs));

        if ($pool === []) {
            return null;
        }

        $weekStart = $now->copy()->utc()->startOfWeek(WeekDay::Wednesday);
        $weekEnd = $weekStart->copy()->addWeek();

        // The opener's week takes over on its own first day.
        if ($nextWeekStart !== null && $nextWeekStart->lessThan($weekEnd)) {
            $weekEnd = $nextWeekStart->copy()->utc();
        }

        $weekIndex = intdiv($weekStart->getTimestamp() - $firstWeekStart->getTimestamp(), 7 * 86400);
        $isoWeek = $weekStart->format('o-\WW');

        return [
            'kind' => self::KIND_ROTATION,
            'slug' => $this->pinnedSlug($isoWeek, $slugs) ?? $pool[$weekIndex % count($pool)],
            'race_id' => null,
            'iso_week' => $isoWeek,
            'week_start' => $weekStart,
            'week_end' => $weekEnd,
            'this_week' => true,
        ];
    }

    /**
     * The track a game_weeks row has already fixed for this week, if it is
     * still in the game.
     *
     * @param  list<string>  $slugs
     */
    private function pinnedSlug(string $isoWeek, array $slugs): ?string
    {
        // Wrapped in an array: Cache::remember never serves a stored null.
        $slug = Cache::remember(self::PIN_CACHE_PREFIX.$isoWeek, now()->addHour(), fn (): array => [
            'slug' => GameWeek::query()->where('iso_week', $isoWeek)->value('track_slug'),
        ])['slug'];

        return is_string($slug) && in_array($slug, $slugs, true) ? $slug : null;
    }
}
