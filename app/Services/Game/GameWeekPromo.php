<?php

declare(strict_types=1);

namespace App\Services\Game;

use App\Enums\F2SessionType;
use App\Models\F2RaceSession;
use App\Models\Race;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;

/**
 * The single data source for every place that promotes the game: the home
 * teaser, the race page strip, the card after a saved prediction, the Tsolov
 * page and the lines inside the regular mails and Telegram posts.
 *
 * One source on purpose: the target time comes from the official ghost file
 * (a SIM_VERSION bump regenerates every ghost, so copy never hardcodes a
 * time), solo laps and races are two separate boards (a race is total_ms from
 * the grid with traffic and must never sit next to a one-lap target), races
 * show one board, the hardest with a race (RaceLeaderboardService::
 * headlineBoard), and every name goes out in the short „Иван П." form.
 *
 * Internal placements pass a `src` (home, race, prediction, tsolov); external
 * entries (mails, Telegram, shares) build their own URL with utm_* through
 * url(). Never both on one link.
 */
class GameWeekPromo
{
    private const CACHE_MINUTES = 10;

    /** Solo rows shown next to the weekend track. */
    private const TOP_LIMIT = 3;

    public function __construct(
        private readonly WeekTrackResolver $weekTrack,
        private readonly LeaderboardService $laps,
        private readonly RaceLeaderboardService $races,
        private readonly GameAccess $access,
    ) {}

    /**
     * The week's track: the nearest calendar race whose circuit is in the
     * game, or the off-season rotation track (see WeekTrackResolver). null
     * when the game is closed to whoever asks (GameAccess: off, or locked and
     * the viewer is no admin; commands have no viewer) or neither applies.
     *
     * `kind` is 'race' or 'rotation'. A rotation week is `this_week` but has
     * no race (`race_id` null, `tsolov_here` false), so a placement must
     * check `kind` before it says „F1 races here this weekend".
     *
     * @return array{
     *     kind: 'race'|'rotation',
     *     slug: string,
     *     name: string,
     *     full_name: string,
     *     race_id: int|null,
     *     week_start: string,
     *     url: string,
     *     target_ms: int|null,
     *     solo_top: array<int, array{user_id: int, name: string, lap_ms: int}>,
     *     solo_scope: 'week'|'all',
     *     race_winner: array{user_id: int, name: string, total_ms: int, weekly: bool, laps: int, level: string, board_label: string}|null,
     *     first_time_free: bool,
     *     tsolov_here: bool,
     *     next_track: array{slug: string, name: string}|null,
     *     this_week: bool,
     *     desktop_hint: bool,
     * }|null
     */
    public function current(?string $source = null): ?array
    {
        if (! $this->access->isOpenToViewer()) {
            return null;
        }

        $week = $this->weekTrack->resolve();

        if ($week === null) {
            return null;
        }

        $key = sprintf('game.promo.week.%s.%s.%d', $week['slug'], $week['kind'], $week['week_start']->getTimestamp()).$this->access->cacheSuffix();

        // Wrapped in an array: Cache::remember never serves a stored null,
        // and an empty week must not hit the database on every home view.
        $promo = Cache::remember($key, now()->addMinutes(self::CACHE_MINUTES), fn (): array => [
            'promo' => $this->buildWeek($week),
        ])['promo'];

        // In a gap week the resolver already returns the NEXT game track
        // (Singapore on 01.10), which is not „this weekend" yet. The rule
        // lives in the resolver only, so the teaser, the Tsolov gate and the
        // Telegram guard can never disagree about which week it is.
        $thisWeek = $week['this_week'];

        return [
            ...$promo,
            'url' => $this->internalUrl($promo['slug'], $source),
            'this_week' => $thisWeek,
            'tsolov_here' => $promo['tsolov_here'] && $thisWeek,
            // Outside the cache: flipping the env flag must apply at once.
            'desktop_hint' => $this->desktopHint(),
        ];
    }

    /**
     * The lighter promo for one track (a race page, the card after a saved
     * prediction). null when the game is off or the track is not in it.
     *
     * @return array{slug: string, name: string, url: string, target_ms: int|null, first_time_free: bool, desktop_hint: bool}|null
     */
    public function forTrack(?string $slug, ?string $source = null): ?array
    {
        if (! $this->access->isOpenToViewer() || ! $this->isGameTrack($slug)) {
            return null;
        }

        /** @var string $slug */
        $promo = Cache::remember("game.promo.track.{$slug}".$this->access->cacheSuffix(), now()->addMinutes(self::CACHE_MINUTES), fn (): array => [
            'slug' => $slug,
            'name' => $this->trackName($slug),
            'target_ms' => $this->targetMs($slug),
            'first_time_free' => $this->laps->bests($slug)['lap_ms'] === null,
        ]);

        return [
            ...$promo,
            'url' => $this->internalUrl($slug, $source),
            'desktop_hint' => $this->desktopHint(),
        ];
    }

    /**
     * A link into the game on the given track. Internal placements pass
     * ['src' => 'home'] and $absolute = false; mails and Telegram pass
     * utm_source/utm_medium/utm_campaign and keep the absolute URL.
     *
     * @param  array<string, string>  $query
     */
    public function url(string $slug, array $query = [], bool $absolute = true): string
    {
        return route('game', ['track' => $slug, ...$query], $absolute);
    }

    /**
     * The official ghost's lap time — what every placement calls „Цел".
     *
     * Read from public/game-ghosts/{slug}.json and cached per file mtime and
     * SIM_VERSION: the file also holds the frames (100–200 KB), and a ghost
     * built for another simulation version is not a fair target, so it
     * yields null rather than a stale number.
     */
    public function targetMs(string $slug): ?int
    {
        if (! $this->isGameTrack($slug)) {
            return null;
        }

        $path = public_path("game-ghosts/{$slug}.json");

        if (! is_file($path)) {
            return null;
        }

        $simVersion = (int) config('game.sim_version', 3);
        $key = sprintf('game.promo.target.%s.%d.%d', $slug, (int) filemtime($path), $simVersion);

        return Cache::remember($key, now()->addDay(), function () use ($path, $simVersion): array {
            try {
                $ghost = json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
            } catch (\JsonException) {
                return ['ms' => null];
            }

            if (! is_array($ghost) || (int) ($ghost['v'] ?? 0) !== $simVersion || ! is_numeric($ghost['lapMs'] ?? null)) {
                return ['ms' => null];
            }

            return ['ms' => (int) $ghost['lapMs']];
        })['ms'];
    }

    /**
     * Чичо Падок for the game page (W3.6): the official ghost's lap, sectors
     * and targets (Бронз / Сребро / Злато, the ghost file's `tiers`, C3), sent
     * as `official` by GET /game/leaderboard/{track}. The browser loads the
     * ghost itself only while the device has no ghost of its own on the
     * track, so for everyone else this is the only way to his targets. Read
     * and cached like targetMs(); null without a fair ghost.
     *
     * @return array{lap_ms: int, sectors_ms: list<int>|null, tiers: array<string, array{lap_ms: int, sectors_ms: list<int>|null}>|null}|null
     */
    public function officialTarget(string $slug): ?array
    {
        if (! $this->isGameTrack($slug)) {
            return null;
        }

        $path = public_path("game-ghosts/{$slug}.json");

        if (! is_file($path)) {
            return null;
        }

        $simVersion = (int) config('game.sim_version', 3);
        $key = sprintf('game.promo.official.%s.%d.%d', $slug, (int) filemtime($path), $simVersion);

        return Cache::remember($key, now()->addDay(), function () use ($path, $simVersion): array {
            try {
                $ghost = json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
            } catch (\JsonException) {
                return ['target' => null];
            }

            return ['target' => is_array($ghost) ? self::officialTargetFrom($ghost, $simVersion) : null];
        })['target'];
    }

    /**
     * The `official` record from a decoded ghost file: its own lap is Сребро;
     * a target is kept only with a positive lap time, sectors only as three
     * positive times. The page checks again that Бронз and Злато bracket
     * Сребро (lapTiers.js officialTiers).
     *
     * @param  array<array-key, mixed>  $ghost
     * @return array{lap_ms: int, sectors_ms: list<int>|null, tiers: array<string, array{lap_ms: int, sectors_ms: list<int>|null}>|null}|null
     */
    public static function officialTargetFrom(array $ghost, int $simVersion): ?array
    {
        $lap = self::ghostLap($ghost);

        if ((int) ($ghost['v'] ?? 0) !== $simVersion || $lap === null) {
            return null;
        }

        $tiers = [];

        foreach (['bronze', 'silver', 'gold'] as $tier) {
            $source = is_array($ghost['tiers'] ?? null) ? ($ghost['tiers'][$tier] ?? null) : null;
            $part = is_array($source) ? self::ghostLap($source) : null;

            if ($part !== null) {
                $tiers[$tier] = $part;
            }
        }

        return [...$lap, 'tiers' => $tiers === [] ? null : $tiers];
    }

    /**
     * @param  array<array-key, mixed>  $source
     * @return array{lap_ms: int, sectors_ms: list<int>|null}|null
     */
    private static function ghostLap(array $source): ?array
    {
        if (! is_numeric($source['lapMs'] ?? null) || (int) $source['lapMs'] <= 0) {
            return null;
        }

        $sectors = $source['sectorsMs'] ?? null;
        $valid = is_array($sectors) && array_is_list($sectors) && count($sectors) === 3
            && count(array_filter($sectors, fn (mixed $ms): bool => is_numeric($ms) && (int) $ms > 0)) === 3;

        return [
            'lap_ms' => (int) $source['lapMs'],
            'sectors_ms' => $valid ? array_map(fn (mixed $ms): int => (int) $ms, $sectors) : null,
        ];
    }

    /** „Баку", not „Baku City Circuit" — the name people say out loud. */
    public function trackName(string $slug): string
    {
        $bg = config("game-track-names-bg.{$slug}");

        if (is_string($bg) && $bg !== '') {
            return $bg;
        }

        return $this->catalogueName($slug);
    }

    /**
     * @param  array{kind: 'race'|'rotation', slug: string, race_id: int|null, week_start: Carbon}  $week
     * @return array{
     *     kind: 'race'|'rotation', slug: string, name: string, full_name: string, race_id: int|null, week_start: string,
     *     target_ms: int|null, solo_top: array<int, array{user_id: int, name: string, lap_ms: int}>,
     *     solo_scope: 'week'|'all', race_winner: array{user_id: int, name: string, total_ms: int, weekly: bool, laps: int, level: string, board_label: string}|null,
     *     first_time_free: bool, tsolov_here: bool, next_track: array{slug: string, name: string}|null,
     * }
     */
    private function buildWeek(array $week): array
    {
        $slug = $week['slug'];
        $raceId = $week['race_id'];
        $weekStart = $week['week_start'];

        $weekly = $this->laps->topLaps($slug, null, self::TOP_LIMIT, $weekStart);
        $firstTimeFree = $this->laps->bests($slug)['lap_ms'] === null;

        // An empty week still shows the all-time board: „Иван П. drove 2:51"
        // is the hook, and the copy says which of the two it is.
        $soloScope = $weekly->isEmpty() && ! $firstTimeFree ? 'all' : 'week';
        $solo = $soloScope === 'all' ? $this->laps->topLaps($slug, null, self::TOP_LIMIT) : $weekly;

        // One race line, from the hardest board that has a race (LB-7): a
        // 1-lap Новак sprint is never ranked against a 3-lap Шампион race.
        $weeklyBoard = $this->races->headlineBoard($slug, $weekStart);
        $weeklyRace = $weeklyBoard === null ? null
            : $this->races->topRaces($slug, $weeklyBoard['level'], $weeklyBoard['laps'], null, 1, $weekStart)->first();
        $raceBoard = $weeklyRace !== null ? $weeklyBoard : $this->races->headlineBoard($slug);
        $race = $weeklyRace ?? ($raceBoard === null ? null
            : $this->races->topRaces($slug, $raceBoard['level'], $raceBoard['laps'], null, 1)->first());

        return [
            'kind' => $week['kind'],
            'slug' => $slug,
            'name' => $this->trackName($slug),
            'full_name' => $this->catalogueName($slug),
            'race_id' => $raceId,
            'week_start' => $weekStart->toIso8601String(),
            'target_ms' => $this->targetMs($slug),
            'solo_top' => $solo
                ->map(fn (array $row): array => [
                    'user_id' => $row['user_id'],
                    'name' => $row['name'],
                    'lap_ms' => $row['lap_ms'],
                ])
                ->values()
                ->all(),
            'solo_scope' => $soloScope,
            'race_winner' => $race === null || $raceBoard === null ? null : [
                'user_id' => $race['user_id'],
                'name' => $race['name'],
                'total_ms' => $race['total_ms'],
                'weekly' => $weeklyRace !== null,
                // The board the row comes from, not config: a Спринт is one lap.
                'laps' => $raceBoard['laps'],
                'level' => $raceBoard['level'],
                'board_label' => $this->races->boardLabel($raceBoard['level'], $raceBoard['laps']),
            ],
            'first_time_free' => $firstTimeFree,
            // A rotation week has no race weekend for F2 to share.
            'tsolov_here' => $raceId !== null && $this->tsolovHere($slug, $raceId, $weekStart),
            'next_track' => $this->nextTrack(),
        ];
    }

    /**
     * Does Formula 2 (and so Tsolov) race on this track this weekend? Read
     * from the F2 sessions, not f2_races.race_datetime_utc — that column is
     * NULL for the 2026 season. Day precision: F2 session times are often TBC.
     */
    private function tsolovHere(string $slug, int $raceId, Carbon $weekStart): bool
    {
        if (! config('features.tsolov')) {
            return false;
        }

        $raceAt = Race::query()->whereKey($raceId)->value('race_datetime_utc');

        if ($raceAt === null) {
            return false;
        }

        $windowEnd = Carbon::parse($raceAt)->addDay()->endOfDay();

        return F2RaceSession::query()
            ->whereIn('session_type', [F2SessionType::SprintRace, F2SessionType::FeatureRace])
            ->whereHas('race', fn ($query) => $query->where('circuit_jolpica_id', $slug))
            ->where('scheduled_at_utc', '>=', $weekStart)
            ->where('scheduled_at_utc', '>=', now()->startOfDay())
            ->where('scheduled_at_utc', '<=', $windowEnd)
            ->exists();
    }

    /**
     * The next game track still to be raced. WeekTrackResolver keeps a
     * finished race for three more days, so after the weekend this already
     * points at the following round („Следващата е Сингапур").
     *
     * @return array{slug: string, name: string}|null
     */
    private function nextTrack(): ?array
    {
        $slugs = array_keys((array) config('game.tracks', []));

        if ($slugs === []) {
            return null;
        }

        $slug = Race::query()
            ->whereIn('jolpica_id', $slugs)
            ->where('race_datetime_utc', '>', now())
            ->orderBy('race_datetime_utc')
            ->value('jolpica_id');

        return is_string($slug) ? ['slug' => $slug, 'name' => $this->trackName($slug)] : null;
    }

    private function catalogueName(string $slug): string
    {
        $name = collect($this->laps->trackIndex())->firstWhere('slug', $slug)['name'] ?? null;

        return is_string($name) && $name !== '' ? $name : $slug;
    }

    private function internalUrl(string $slug, ?string $source): string
    {
        return $this->url($slug, $source !== null ? ['src' => $source] : [], false);
    }

    private function isGameTrack(?string $slug): bool
    {
        return is_string($slug) && array_key_exists($slug, (array) config('game.tracks', []));
    }

    private function desktopHint(): bool
    {
        return (bool) config('game.promo.desktop_hint', true);
    }
}
