<?php

declare(strict_types=1);

namespace App\Services\Game;

use App\Models\GameLapRecord;
use App\Models\Race;
use App\Models\User;
use App\Support\DriverName;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Str;
use stdClass;

/**
 * What the game's lobby needs to plan someone's first minute: which track a
 * first run on a phone starts on, whether this player already has a counted
 * lap, which tracks still have no time at all („the first valid time is still
 * free") and the short Bulgarian track names the lobby copy uses. Since W5
 * also the season around the lobby: the order of the tracks along the F1
 * calendar and each circuit's real lap record.
 *
 * Every answer is limited to the tracks in the generated catalogue, so the
 * page never offers a track it cannot load. Laps count the way the
 * leaderboard counts them (GameLapRecord::counted()): the current simulation
 * version and not rejected by the server replay.
 */
class GameLobbyState
{
    public const SEASON_NEXT = 'next';

    public const SEASON_REMAINING = 'remaining';

    public const SEASON_PAST = 'past';

    public const SEASON_CLASSIC = 'classic';

    /** Few corners and long straights: the owner's pick for a first run on a phone. */
    public const DEFAULT_FIRST_RUN_TRACK = 'red_bull_ring';

    /**
     * How long the list of tracks that already have a counted lap is kept.
     * A lap recorded through the leaderboard drops the list at once
     * (forgetTracksWithLaps); the window only bounds the other changes — a
     * replay rejection, a lap written outside LeaderboardService::record —
     * and the lobby costs no query per page load.
     */
    private const TRACKS_WITH_LAPS_TTL_MINUTES = 10;

    /** What the season order reads from a race; races carry far more. */
    private const SEASON_COLUMNS = ['id', 'season_id', 'jolpica_id', 'round', 'race_datetime_utc'];

    public function __construct(
        private readonly WeekTrackResolver $weekTrack,
        private readonly GameAccess $access,
    ) {}

    /**
     * @param  array<int, array<string, mixed>>  $catalogue  public/game-tracks/index.json
     * @return array{
     *     firstRunTrack: string|null,
     *     hasCountedLap: bool,
     *     freeTracks: list<string>,
     *     trackNames: array<string, string>|stdClass,
     *     seasonTracks: list<array{slug: string, round: int|null, dateUtc: string|null, status: 'next'|'remaining'|'past'|'classic'}>,
     *     lapRecords: array<string, array{time: string, driver: string, year: int}|null>|stdClass,
     * }
     */
    public function props(?User $user, array $catalogue): array
    {
        $slugs = $this->catalogueSlugs($catalogue);
        $trackNames = $this->trackNames($slugs);
        $lapRecords = $this->lapRecords($slugs);

        return [
            'firstRunTrack' => $this->firstRunTrack($slugs),
            'hasCountedLap' => $this->hasCountedLap($user),
            'freeTracks' => $this->freeTracks($slugs),
            // The page declares an object keyed by slug; an empty PHP array
            // would reach it as [] instead of {}.
            'trackNames' => $trackNames === [] ? new stdClass : $trackNames,
            'seasonTracks' => $this->seasonTracks($slugs),
            'lapRecords' => $lapRecords === [] ? new stdClass : $lapRecords,
        ];
    }

    /**
     * Every catalogue track once, in the order the season gives them (W5.9):
     * the next race's track first (in the off-season, the week's rotation
     * track), then the season's rounds still to come, then the rounds already
     * run, the latest first, then the classics in catalogue order.
     *
     * The season is the next race's. Without a next race (an off-season
     * rotation week, or nothing resolved) it is the season of the latest race
     * run on any circuit, and in a rotation week the rounds still to come are
     * only the next game-track race, the opener of the following season once
     * it is synced. A track keeps its first place only: a rotation track that
     * raced this season is 'next', not also 'past'.
     *
     * Statuses are computed per call from now(), never cached, so a round
     * moves from the rounds to come to the rounds run as soon as its start
     * has passed. The week's own track stays 'next' until the resolver lets
     * go of it, three days after its start.
     *
     * @param  list<string>  $slugs  catalogue order
     * @return list<array{slug: string, round: int|null, dateUtc: string|null, status: 'next'|'remaining'|'past'|'classic'}>
     */
    public function seasonTracks(array $slugs): array
    {
        if ($slugs === []) {
            return [];
        }

        $now = Carbon::now();
        $week = $this->weekTrack->resolve();
        $nextRace = $week !== null && $week['race_id'] !== null
            ? Race::query()->find($week['race_id'], self::SEASON_COLUMNS)
            : null;
        $seasonId = $nextRace !== null ? (int) $nextRace->season_id : $this->latestRunSeasonId($now);

        [$run, $toCome] = $this->seasonRaces($seasonId, $slugs)
            ->partition(fn (Race $race): bool => $race->race_datetime_utc->lessThanOrEqualTo($now));

        if ($week !== null && $week['kind'] === WeekTrackResolver::KIND_ROTATION) {
            $toCome = Collection::make([$this->firstRaceAfter($now, $slugs)])->filter();
        }

        /** @var list<array{0: string, 1: Race|null, 2: string}> $candidates */
        $candidates = [];

        if ($week !== null) {
            $candidates[] = [$week['slug'], $nextRace, self::SEASON_NEXT];
        }

        foreach ($toCome as $race) {
            $candidates[] = [(string) $race->jolpica_id, $race, self::SEASON_REMAINING];
        }

        foreach ($run->reverse() as $race) {
            $candidates[] = [(string) $race->jolpica_id, $race, self::SEASON_PAST];
        }

        foreach ($slugs as $slug) {
            $candidates[] = [$slug, null, self::SEASON_CLASSIC];
        }

        $inCatalogue = array_flip($slugs);
        $tracks = [];

        foreach ($candidates as [$slug, $race, $status]) {
            if (! isset($inCatalogue[$slug]) || isset($tracks[$slug])) {
                continue;
            }

            $tracks[$slug] = [
                'slug' => $slug,
                'round' => $race?->round,
                'dateUtc' => $race?->race_datetime_utc?->copy()->utc()->toIso8601String(),
                'status' => $status,
            ];
        }

        return array_values($tracks);
    }

    /**
     * The real F1 lap record of every catalogue track (W5.11), from
     * config/circuit-data.php: the time as written there (m:ss.xxx, the
     * game's own format), the driver in the site's Bulgarian spelling where
     * config/driver-names-bg.php has it, and the year. null where the config
     * has no record the owner trusts.
     *
     * @param  list<string>  $slugs
     * @return array<string, array{time: string, driver: string, year: int}|null>
     */
    public function lapRecords(array $slugs): array
    {
        $records = [];

        foreach ($slugs as $slug) {
            $circuit = (array) config("circuit-data.{$slug}", []);
            $time = $circuit['lap_record_time'] ?? null;
            $driver = $circuit['lap_record_driver'] ?? null;
            $year = $circuit['lap_record_year'] ?? null;

            $records[$slug] = is_string($time) && $time !== '' && is_string($driver) && $driver !== '' && is_int($year) ? [
                'time' => $time,
                'driver' => DriverName::display(Str::slug($driver), $driver),
                'year' => $year,
            ] : null;
        }

        return $records;
    }

    /**
     * The configured first-run track, or null when the catalogue does not
     * have it (the page then keeps its usual order).
     *
     * @param  list<string>  $slugs
     */
    public function firstRunTrack(array $slugs): ?string
    {
        $slug = config('game.first_run_track', self::DEFAULT_FIRST_RUN_TRACK);

        return is_string($slug) && in_array($slug, $slugs, true) ? $slug : null;
    }

    /** Whether this player has any lap the leaderboard counts; a guest has none. */
    public function hasCountedLap(?User $user): bool
    {
        if ($user === null) {
            return false;
        }

        return GameLapRecord::query()->whereBelongsTo($user)->counted()->exists();
    }

    /**
     * Catalogue tracks with no counted solo lap from anyone, in catalogue order.
     *
     * @param  list<string>  $slugs
     * @return list<string>
     */
    public function freeTracks(array $slugs): array
    {
        return array_values(array_diff($slugs, $this->tracksWithCountedLaps()));
    }

    /**
     * „Ред Бул Ринг", not „Red Bull Ring" — only for catalogue tracks.
     *
     * @param  list<string>  $slugs
     * @return array<string, string>
     */
    public function trackNames(array $slugs): array
    {
        $names = (array) config('game-track-names-bg', []);
        $known = [];

        foreach ($slugs as $slug) {
            $name = $names[$slug] ?? null;

            if (is_string($name) && $name !== '') {
                $known[$slug] = $name;
            }
        }

        return $known;
    }

    /**
     * One grouped query, cached. The key carries the simulation version, so a
     * version bump (a board reset) frees every track at once.
     *
     * @return list<string>
     */
    private function tracksWithCountedLaps(): array
    {
        return Cache::remember(
            $this->tracksWithLapsKey(),
            now()->addMinutes(self::TRACKS_WITH_LAPS_TTL_MINUTES),
            fn (): array => GameLapRecord::query()
                ->counted()
                ->groupBy('track_slug')
                ->pluck('track_slug')
                ->map(fn (mixed $slug): string => (string) $slug)
                ->values()
                ->all(),
        );
    }

    /**
     * Drops the cached list. Called when a lap is recorded (it counts at once,
     * pending included): the first time on a track takes it off „още е
     * свободно" on the next lobby load, instead of up to ten minutes later —
     * the first claimant reloading to see their position would otherwise be
     * told the time is still free. The TTL stays for everything else (a
     * rejection by the replay frees the track when the window ends).
     */
    public function forgetTracksWithLaps(): void
    {
        Cache::forget($this->tracksWithLapsKey());
    }

    /** Keyed by the simulation version: a version bump (board reset) frees every track. */
    private function tracksWithLapsKey(): string
    {
        return 'game.lobby.tracks-with-laps.v'.(int) config('game.sim_version', 3).$this->access->cacheSuffix();
    }

    /** The season of the latest race already run, on any circuit. */
    private function latestRunSeasonId(Carbon $now): ?int
    {
        $seasonId = Race::query()
            ->whereNotNull('race_datetime_utc')
            ->where('race_datetime_utc', '<=', $now)
            ->orderByDesc('race_datetime_utc')
            ->value('season_id');

        return $seasonId === null ? null : (int) $seasonId;
    }

    /**
     * The season's races on catalogue tracks, in calendar order. A race with
     * no date yet is left out, as NextRaceResolver leaves it out.
     *
     * @param  list<string>  $slugs
     * @return Collection<int, Race>
     */
    private function seasonRaces(?int $seasonId, array $slugs): Collection
    {
        if ($seasonId === null) {
            return new Collection;
        }

        return Race::query()
            ->where('season_id', $seasonId)
            ->whereIn('jolpica_id', $slugs)
            ->whereNotNull('race_datetime_utc')
            ->orderBy('race_datetime_utc')
            ->get(self::SEASON_COLUMNS);
    }

    /**
     * The next race on a catalogue track, whatever its season.
     *
     * @param  list<string>  $slugs
     */
    private function firstRaceAfter(Carbon $now, array $slugs): ?Race
    {
        return Race::query()
            ->whereIn('jolpica_id', $slugs)
            ->where('race_datetime_utc', '>', $now)
            ->orderBy('race_datetime_utc')
            ->first(self::SEASON_COLUMNS);
    }

    /**
     * @param  array<int, array<string, mixed>>  $catalogue
     * @return list<string>
     */
    private function catalogueSlugs(array $catalogue): array
    {
        $slugs = [];

        foreach ($catalogue as $track) {
            if (is_array($track) && is_string($track['slug'] ?? null) && $track['slug'] !== '') {
                $slugs[] = $track['slug'];
            }
        }

        return $slugs;
    }
}
