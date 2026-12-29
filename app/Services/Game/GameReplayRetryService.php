<?php

declare(strict_types=1);

namespace App\Services\Game;

use App\Jobs\ValidateGameLapJob;
use App\Jobs\ValidateGameRaceJob;
use App\Models\GameLapRecord;
use App\Models\GameRaceRecord;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Collection;

/**
 * Laps and races in 'error': their replay failed on our side, so they count
 * nowhere (GameLapRecord::scopeCounted). game:review-sweep sends them to the
 * queue again every hour, so an honest time comes back by itself once the
 * fault is gone.
 *
 * Only the replay brings a record back: it stays 'error' while it waits. A
 * record that still has a job in the queue gets no second one (the jobs are
 * ShouldBeUnique).
 */
class GameReplayRetryService
{
    /**
     * Counted from the drive. Two weeks and not a day: the worker once slept for
     * thirteen days, and a lap that comes out of such a queue needs a second try
     * as well when its first one fails. Fifty a run bring back 1,200 a day, less
     * than one busy evening can lose.
     */
    private const WINDOW_DAYS = 14;

    /** Laps and races of one run together: the one worker replays the new ones too. */
    private const PER_RUN = 50;

    /**
     * What the next run sends to the queue: whoever has waited longest since
     * his last try goes first, so fifty hopeless records block nobody.
     *
     * @return Collection<int, GameLapRecord|GameRaceRecord>
     */
    public function due(): Collection
    {
        $laps = $this->failed(GameLapRecord::query());
        $races = $this->failed(GameRaceRecord::query())
            ->where('race_version', (int) config('game.race_version', 1));

        return $laps->get()->toBase()
            ->concat($races->get())
            ->sortBy('updated_at')
            ->take(self::PER_RUN)
            ->values();
    }

    /** @return int how many records this run asked the queue to replay */
    public function requeue(): int
    {
        $due = $this->due();

        foreach ($due as $record) {
            // The time of the try, for the order above.
            $record->touch();

            $record instanceof GameLapRecord
                ? ValidateGameLapJob::dispatch($record->id)
                : ValidateGameRaceJob::dispatch($record->id);
        }

        return $due->count();
    }

    /**
     * Without the trace and the frames: hundreds of KB a row, unused here.
     *
     * @template TRecord of GameLapRecord|GameRaceRecord
     *
     * @param  Builder<TRecord>  $records
     * @return Builder<TRecord>
     */
    private function failed(Builder $records): Builder
    {
        return $records
            ->select(['id', 'updated_at'])
            ->where('verify_status', 'error')
            ->whereNotNull('input_trace')
            ->where('sim_version', (int) config('game.sim_version', 3))
            ->where('created_at', '>=', now()->subDays(self::WINDOW_DAYS))
            ->orderBy('updated_at')
            ->orderBy('id')
            ->limit(self::PER_RUN);
    }
}
