<?php

declare(strict_types=1);

namespace App\Services\Game;

use App\Models\GameFailure;
use App\Models\GameSession;
use App\Models\GameVisit;
use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Builder;

/**
 * The game's funnel for one time window, shared by the Filament stat and the
 * daily admin mail so both tell the same story.
 *
 * One source per population, never summed twice: guests exist only in
 * game_visits (views and starts), registered players' attempts only in
 * game_sessions (their views are in game_visits too, their starts are not).
 * Every query here names its visit kind, so the later guest steps in
 * game_visits (sector1, lap, share — GameVisit::STEP_KINDS) never leak into
 * views or starts; they are not in these counts yet.
 *
 * People are counted the way the visit table allows: a guest is a daily
 * hash, so the same guest on two days is two people; a registered player is
 * one person for the whole window. Admins are left out everywhere — the owner
 * tests all day and would otherwise fill the "valid lap" step alone.
 */
class GameFunnel
{
    /** Mirrors sessionTracker.js, which reports `moving` at speed >= 3 km/h. */
    public const MOVING_KMH = 3.0;

    /** sim.js splits every lap into three equal-length sectors. */
    public const END_OF_SECTOR_ONE = 1 / 3;

    /**
     * @return array{views: int, mobile_views: int, guest_openers: int, user_openers: int, guest_starts: int, guest_starters: int, sessions: int, started: int, moved: int, sector_one: int, lapped: int, valid: int}
     */
    public function counts(CarbonInterface $from, CarbonInterface $to): array
    {
        $views = GameVisit::query()->where('kind', GameVisit::KIND_VIEW)->whereBetween('created_at', [$from, $to]);
        $starts = GameVisit::query()->where('kind', GameVisit::KIND_START)->whereBetween('created_at', [$from, $to]);

        $sessions = GameSession::query()
            ->whereBetween('created_at', [$from, $to])
            ->whereHas('user', fn (Builder $query) => $query->where('is_admin', false))
            ->toBase()
            ->selectRaw(
                'COUNT(*) AS sessions,'
                .' COUNT(DISTINCT user_id) AS started,'
                .' COUNT(DISTINCT CASE WHEN max_speed >= ? THEN user_id END) AS moved,'
                .' COUNT(DISTINCT CASE WHEN max_progress >= ? THEN user_id END) AS sector_one,'
                .' COUNT(DISTINCT CASE WHEN lap_count > 0 THEN user_id END) AS lapped,'
                .' COUNT(DISTINCT CASE WHEN valid_lap_count > 0 THEN user_id END) AS valid',
                [self::MOVING_KMH, self::END_OF_SECTOR_ONE],
            )
            ->first();

        return [
            'views' => (clone $views)->count(),
            'mobile_views' => (clone $views)->where('device', GameSession::DEVICE_MOBILE)->count(),
            'guest_openers' => (clone $views)->whereNull('user_id')->distinct()->count('visitor_key'),
            'user_openers' => (clone $views)->whereNotNull('user_id')->distinct()->count('user_id'),
            'guest_starts' => (clone $starts)->count(),
            'guest_starters' => (clone $starts)->distinct()->count('visitor_key'),
            'sessions' => (int) ($sessions->sessions ?? 0),
            'started' => (int) ($sessions->started ?? 0),
            'moved' => (int) ($sessions->moved ?? 0),
            'sector_one' => (int) ($sessions->sector_one ?? 0),
            'lapped' => (int) ($sessions->lapped ?? 0),
            'valid' => (int) ($sessions->valid ?? 0),
        ];
    }

    /**
     * People who opened the game, per link label (utm_source, else src),
     * most first. Visits without a label are under the '' key.
     *
     * @return array<string, int>
     */
    public function sources(CarbonInterface $from, CarbonInterface $to): array
    {
        return GameVisit::query()
            ->where('kind', GameVisit::KIND_VIEW)
            ->whereBetween('created_at', [$from, $to])
            ->selectRaw(GameVisit::SOURCE_SQL.' AS source, COUNT(DISTINCT visitor_key) AS people')
            ->groupByRaw(GameVisit::SOURCE_SQL)
            ->orderByDesc('people')
            ->orderBy('source')
            ->toBase()
            ->get()
            ->mapWithKeys(fn (object $row): array => [(string) ($row->source ?? '') => (int) $row->people])
            ->all();
    }

    /** Failures the game reported from the browser (Track B's beacon). */
    public function failures(CarbonInterface $from, CarbonInterface $to): int
    {
        return GameFailure::query()->whereBetween('created_at', [$from, $to])->count();
    }
}
