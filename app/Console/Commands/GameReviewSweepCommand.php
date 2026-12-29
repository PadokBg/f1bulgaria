<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Models\GameLapRecord;
use App\Services\Game\GameLapReviewService;
use App\Services\Game\GameReplayRetryService;
use App\Support\LapTime;
use Illuminate\Console\Command;

/**
 * The 48 h auto-approval of the anti-cheat review (W3.8, owner answer D7-5:
 * flag, a line in the daily report, auto-approve unless rejected). Hourly in
 * routes/console.php.
 *
 * A lap in 'review' already counts on the boards; approving it here gives it
 * the badges it earned and lets the Monday wrap see it. Йордан can decide
 * sooner in Filament („Обиколки за преглед“); whatever he left alone is
 * approved, because nothing on this site may wait for a moderator.
 *
 * Idempotent: a second run finds nothing past the window still in review.
 *
 * The same run gives the laps and races whose replay failed on our side
 * another try (GameReplayRetryService). Time alone never approves those.
 */
class GameReviewSweepCommand extends Command
{
    protected $signature = 'game:review-sweep
        {--dry-run : Само показва кои обиколки биха се одобрили}';

    protected $description = 'Одобрява обиколките в преглед, по които няма решение 48 ч, и им дава значките; праща за ново преиграване тези, при които грешката е наша.';

    public function handle(GameLapReviewService $reviews, GameReplayRetryService $replays): int
    {
        if ($this->option('dry-run')) {
            $this->info("[dry-run] За ново преиграване след грешка при нас: {$replays->due()->count()}.");

            $due = $reviews->overdue()->orderBy('id')->get(['id', 'user_id', 'track_slug', 'lap_ms', 'review_reason']);

            $this->info("[dry-run] За автоматично одобрение: {$due->count()}.");
            $due->each(fn (GameLapRecord $lap) => $this->line('  · '.$this->describe($lap)));

            return self::SUCCESS;
        }

        $retried = $replays->requeue();

        if ($retried > 0) {
            $this->info("Пратени за ново преиграване след грешка при нас: {$retried}.");
        }

        $approved = $reviews->approveOverdue();

        if ($approved === []) {
            $this->line('Няма обиколки с изтекъл срок за преглед.');

            return self::SUCCESS;
        }

        $this->info('Одобрени автоматично: '.count($approved).'.');

        foreach ($approved as $lap) {
            $this->line('  · '.$this->describe($lap));
        }

        return self::SUCCESS;
    }

    private function describe(GameLapRecord $lap): string
    {
        $reason = GameLapRecord::REVIEW_REASON_LABELS[$lap->review_reason ?? ''] ?? (string) $lap->review_reason;

        return "№ {$lap->id}: потребител {$lap->user_id}, {$lap->track_slug}, ".LapTime::format($lap->lap_ms)." ({$reason})";
    }
}
