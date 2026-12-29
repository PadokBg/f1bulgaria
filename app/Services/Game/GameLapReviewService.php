<?php

declare(strict_types=1);

namespace App\Services\Game;

use App\Models\GameLapRecord;
use App\Services\Badges\BadgeService;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Log;

/**
 * The decisions on a solo lap in 'review' (W3.8, owner answer D7-5): Йордан's
 * „Одобри“ / „Отхвърли“ in Filament, and the hourly game:review-sweep that
 * approves whatever he left alone for auto_approve_hours.
 *
 * Nothing waits on him: the lap counts on the boards from the moment it was
 * flagged. What waits is what cannot be taken back: badges (BadgeService
 * never revokes) and the Monday wrap (verified laps only).
 *
 * Every decision is a conditional update from 'review', so a click and the
 * sweep in the same second decide once, and the badges are evaluated once.
 */
class GameLapReviewService
{
    public function __construct(private readonly BadgeService $badges) {}

    /**
     * review → verified, then the ghost housekeeping the review held back and
     * the badges the lap earned. false when the lap was no longer in review
     * (already decided by the other path).
     */
    public function approve(GameLapRecord $record): bool
    {
        $decided = GameLapRecord::query()
            ->whereKey($record->getKey())
            ->inReview()
            ->update(['verify_status' => 'verified', 'reviewed_at' => now()]);

        if ($decided === 0) {
            return false;
        }

        $record->refresh();

        // Verified now, so the player's slower ghost the review kept can go (LB-A39).
        try {
            GameLapRecord::pruneGhostFrames($record->user_id, $record->track_slug);
        } catch (\Throwable $e) {
            // The approval stands: a spare ghost is dead weight, not a wrong board.
            Log::warning('game: изчистването на духовете след одобрение гръмна', [
                'record' => $record->getKey(),
                'error' => $e->getMessage(),
            ]);
        }

        try {
            $this->badges->evaluateForGameLap($record);
        } catch (\Throwable $e) {
            // The approval stands: badges are a reward, not the decision.
            Log::warning('game: значките след одобрение гръмнаха', [
                'record' => $record->getKey(),
                'error' => $e->getMessage(),
            ]);
        }

        return true;
    }

    /**
     * review → rejected: off every board (counted() drops it) and no ghost,
     * the same end as a lap the replay itself rejects. The player's previous
     * ghost was kept while this lap waited (LB-A39), so a lap rejected by
     * mistake leaves them the ghost they had.
     *
     * While it counted, the lap held the track record against every honest
     * lap verified meanwhile, so the record badge goes to whoever holds the
     * record now (BadgeService::awardTrackRecordHolders).
     */
    public function reject(GameLapRecord $record): bool
    {
        $decided = GameLapRecord::query()
            ->whereKey($record->getKey())
            ->inReview()
            ->update(['verify_status' => 'rejected', 'reviewed_at' => now(), 'ghost_frames' => null]);

        if ($decided === 0) {
            return false;
        }

        $record->refresh();

        Log::notice('game: обиколка отхвърлена при преглед', [
            'record' => $record->getKey(),
            'user' => $record->user_id,
            'track' => $record->track_slug,
            'lap_ms' => $record->lap_ms,
            'reason' => $record->review_reason,
        ]);

        try {
            $this->badges->awardTrackRecordHolders($record->track_slug);
        } catch (\Throwable $e) {
            // The rejection stands: the badge is a reward, not the decision.
            Log::warning('game: рекордът след отхвърляне при преглед гръмна', [
                'record' => $record->getKey(),
                'error' => $e->getMessage(),
            ]);
        }

        return true;
    }

    /**
     * Laps whose review window has closed: flagged at least
     * auto_approve_hours ago (created_at for a review row without
     * flagged_at, which only a manual edit can leave).
     *
     * @return Builder<GameLapRecord>
     */
    public function overdue(?Carbon $now = null): Builder
    {
        $cutoff = ($now ?? now())->copy()->subHours((int) config('game.review.auto_approve_hours', 48));

        return GameLapRecord::query()
            ->inReview()
            ->where(function (Builder $query) use ($cutoff): void {
                $query->where('flagged_at', '<=', $cutoff)
                    ->orWhere(fn (Builder $inner) => $inner->whereNull('flagged_at')->where('created_at', '<=', $cutoff));
            });
    }

    /**
     * The sweep: approves every overdue lap, oldest first. Idempotent — a
     * second run finds nothing left in review past the window.
     *
     * @return list<GameLapRecord> the laps this run approved
     */
    public function approveOverdue(?Carbon $now = null): array
    {
        $approved = [];

        // Without the heavy columns: the trace and the frames are hundreds
        // of KB a row, and approve() reloads the one row it needs.
        $this->overdue($now)
            ->select(['id', 'user_id', 'track_slug', 'lap_ms', 'review_reason', 'flagged_at', 'created_at'])
            ->lazyById(100)
            ->each(function (GameLapRecord $record) use (&$approved): void {
                if ($this->approve($record)) {
                    $approved[] = $record;
                }
            });

        return $approved;
    }
}
