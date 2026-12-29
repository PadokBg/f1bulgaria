<?php

declare(strict_types=1);

namespace App\Jobs;

use App\Models\GameLapRecord;
use App\Services\Badges\BadgeService;
use App\Services\Game\NodeReplayRunner;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldBeUnique;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\Middleware\WithoutOverlapping;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Преиграва записан вход през СЪЩАТА симулация като клиента (Node,
 * scripts/game/validate-lap.mjs) и отбелязва дали времето се възпроизвежда.
 *
 * The replay must be bit-exact with the browser: the simulation uses only
 * + − × / √ and dmath.js, never the engine's Math.sin/cos/tan/atan2, so
 * Chrome, Firefox, Safari and Node reach the same bits (dmath-selftest.mjs).
 * A divergence is never a few milliseconds; it is a different run.
 * A failure of ours (no node, a broken script, no time) gives 'error': the lap
 * leaves the boards, because nobody knows whether its time is true, and
 * game:review-sweep sends it here again (GameReplayRetryService).
 *
 * A reproduced lap that looks like a bot (reviewReason()) becomes 'review'
 * instead of 'verified': on the boards at once, badges and the Monday wrap
 * only after Йордан's „Одобри“ in Filament or game:review-sweep 48 h later.
 */
class ValidateGameLapJob implements ShouldBeUnique, ShouldQueue
{
    use Dispatchable;
    use InteractsWithQueue;
    use Queueable;
    use SerializesModels;

    /**
     * Slack between the claimed and the replayed time, ms. An honest client
     * computes the same ticks, so it matches exactly; the record always
     * stores the replayed time, so the slack gives a forger nothing.
     */
    private const TOLERANCE_MS = 120;

    /**
     * The longest one replay may take. A lap needs about a second on the
     * server, the longest trace the validator takes two; the rest is for an
     * overloaded machine. The order must stay: this < $timeout < the overlap
     * lock < the queue's retry_after.
     */
    public const REPLAY_SECONDS = 20;

    public int $timeout = 120;

    /**
     * One job a lap in the queue: while the first one waits (the worker may be
     * down for hours), the hourly retry adds no second one.
     */
    public int $uniqueFor = 86400;

    /**
     * How often the queue may hand the job out. Waiting for the lock below
     * counts as an attempt, so two were too few: after a worker that died in
     * the middle the lock stays until it expires, and the player's next lap
     * on that track ran out of attempts and stayed 'pending' for good. Twelve
     * waits of 15 s are longer than the lock lives.
     */
    public int $tries = 12;

    /** A job that throws gets one more try, as before. */
    public int $maxExceptions = 2;

    /** Past the timeout Node has long been stopped (REPLAY_SECONDS): not a case for a retry. */
    public bool $failOnTimeout = true;

    public function __construct(public readonly int $recordId) {}

    public function uniqueId(): string
    {
        return (string) $this->recordId;
    }

    /**
     * Две едновременни валидации на един потребител+писта могат взаимно да си
     * изтрият кадрите на духа (prune-ът е read-then-write) — сериализират се.
     *
     * @return array<int, object>
     */
    public function middleware(): array
    {
        $record = GameLapRecord::query()->find($this->recordId, ['user_id', 'track_slug']);

        if ($record === null) {
            return [];
        }

        return [
            (new WithoutOverlapping("game-lap:{$record->user_id}:{$record->track_slug}"))
                ->releaseAfter(15)
                // Longer than $timeout, shorter than the queue's retry_after:
                // the job of a dead worker finds its own lock gone.
                ->expireAfter(150),
        ];
    }

    /**
     * The queue gave the job up: 'error' says so, where 'pending' would promise
     * a replay that never comes and keep the time on the boards for good.
     */
    public function failed(?Throwable $e): void
    {
        $this->markUnverified();

        Log::error('game: обиколката остана без преиграване', [
            'record' => $this->recordId,
            'error' => $e?->getMessage(),
        ]);
    }

    public function handle(NodeReplayRunner $runner): void
    {
        $record = GameLapRecord::query()->find($this->recordId);

        if ($record === null || $record->input_trace === null) {
            return;
        }

        // A deploy may leave v2 jobs in the queue. Reject them before starting
        // Node: v3 is a deliberately fresh leaderboard and the current replay
        // engine cannot authoritatively validate an older physics model.
        if ($record->sim_version !== (int) config('game.sim_version', 3)) {
            $record->update(['verify_status' => 'rejected', 'verified_lap_ms' => null]);

            return;
        }

        $trackFile = public_path("game-tracks/{$record->track_slug}.json");

        if (! file_exists($trackFile)) {
            $this->markUnverified();

            return;
        }

        $result = $runner->run('scripts/game/validate-lap.mjs', [
            'trackFile' => $trackFile,
            'trace' => $record->input_trace,
        ], $record->id, self::REPLAY_SECONDS);

        if ($result === null) {
            $this->markUnverified();

            return;
        }

        $status = (string) ($result['status'] ?? 'bad_trace');
        $replayedMs = isset($result['lapMs']) && is_numeric($result['lapMs'])
            ? (int) $result['lapMs']
            : null;

        // trace.v е под контрола на клиента: несъвпадаща версия НЕ Е билет за
        // доверие (иначе {"v":999,...} байпасва цялата валидация) — отхвърля
        // се. При вдигане на SIM_VERSION клиенти със стар кеш губят записи до
        // рефреш — цената на честна класация.
        if ($status === 'version_mismatch') {
            $record->update(['verify_status' => 'rejected', 'verified_lap_ms' => null]);
            Log::notice('game: обиколка с несъвпадаща версия на симулацията', [
                'record' => $record->id,
                'sim_version' => $record->sim_version,
            ]);
            $this->settleTrackRecord($record);

            return;
        }

        // Заявеният sim_version трябва да съвпада с този в самия трейс.
        try {
            $traceVersion = json_decode($record->input_trace, true, 8, JSON_THROW_ON_ERROR)['v'] ?? null;
        } catch (\JsonException) {
            $traceVersion = null;
        }

        if ($traceVersion !== $record->sim_version) {
            $record->update(['verify_status' => 'rejected', 'verified_lap_ms' => null]);
            $this->settleTrackRecord($record);

            return;
        }

        $reproduced = $status === 'finished'
            && ($result['valid'] ?? false) === true
            && $replayedMs !== null
            && abs($replayedMs - $record->lap_ms) <= self::TOLERANCE_MS;

        // Informational only (an icon in W5.10), never a verdict: a script
        // can write ladder bytes as easily as a phone. Kept on every outcome.
        $steerClass = GameLapRecord::steerClassOf($result['steerClass'] ?? null);

        if ($reproduced) {
            // ПРЕИГРАНОТО време е авторитетното — иначе толерансът е безплатен
            // подарък (клиент би заявил replayed − 119 ms и би минал).
            $sectors = is_array($result['sectorsMs'] ?? null) ? $result['sectorsMs'] : [null, null, null];

            // Кадрите от преиграването = сървърният дух за дуелите. Таван
            // срещу раздут изход (~90 KB е нормална обиколка).
            $frames = is_string($result['frames'] ?? null) && strlen($result['frames']) <= 4_000_000
                ? $result['frames']
                : null;

            // Before the update: the P1 rule compares with the board as it
            // stood without this lap.
            $reviewReason = $this->reviewReason($record, $replayedMs);

            // A lap already in review that is validated again (the job
            // dispatched once more by hand) keeps its first flag: the 48 h
            // until game:review-sweep never start over (LB-A33).
            $flaggedAt = $record->verify_status === 'review' && $record->flagged_at !== null
                ? $record->flagged_at
                : now();

            $record->update([
                'verify_status' => $reviewReason === null ? 'verified' : 'review',
                'verified_lap_ms' => $replayedMs,
                'lap_ms' => $replayedMs,
                'sector1_ms' => is_numeric($sectors[0] ?? null) ? (int) $sectors[0] : $record->sector1_ms,
                'sector2_ms' => is_numeric($sectors[1] ?? null) ? (int) $sectors[1] : $record->sector2_ms,
                'sector3_ms' => is_numeric($sectors[2] ?? null) ? (int) $sectors[2] : $record->sector3_ms,
                'ghost_frames' => $frames,
                'lap_ticks' => is_numeric($result['lapTicks'] ?? null) ? (int) $result['lapTicks'] : null,
                'steer_class' => $steerClass,
                'review_reason' => $reviewReason,
                'flagged_at' => $reviewReason === null ? null : $flaggedAt,
            ]);

            // A lap in review keeps its ghost (it is on the boards at once),
            // and so does the player's previous best until the review decides
            // (LB-A39): a lap rejected by mistake must not cost them that one.
            GameLapRecord::pruneGhostFrames($record->user_id, $record->track_slug);

            if ($reviewReason !== null) {
                Log::notice('game: обиколка за преглед', [
                    'record' => $record->id,
                    'user' => $record->user_id,
                    'track' => $record->track_slug,
                    'lap_ms' => $replayedMs,
                    'reason' => $reviewReason,
                ]);

                // Badges wait for „Одобри“ or game:review-sweep (W3.8).
                return;
            }

            // Значките — чак СЛЕД потвърждението (отхвърлена обиколка не бива
            // да е раздала значки). Провал тук не проваля валидацията.
            try {
                app(BadgeService::class)->evaluateForGameLap($record->refresh());
            } catch (Throwable $e) {
                Log::warning('game: значките след валидация гръмнаха', [
                    'record' => $record->id,
                    'error' => $e->getMessage(),
                ]);
            }

            return;
        }

        $record->update([
            'verify_status' => 'rejected',
            'verified_lap_ms' => $replayedMs,
            'steer_class' => $steerClass,
        ]);

        if (! $reproduced) {
            Log::notice('game: обиколка отхвърлена от преиграването', [
                'record' => $record->id,
                'claimed_ms' => $record->lap_ms,
                'replayed_ms' => $replayedMs,
                'status' => $status,
            ]);
        }

        $this->settleTrackRecord($record);
    }

    /**
     * Nobody could replay the lap: off the boards until somebody has. The
     * verdict of an earlier run stays (the queue may hand a job out twice).
     */
    private function markUnverified(): void
    {
        $record = GameLapRecord::query()
            ->whereKey($this->recordId)
            ->where('verify_status', 'pending')
            ->first(['id', 'track_slug']);

        if ($record === null) {
            return;
        }

        $record->update(['verify_status' => 'error']);
        $this->settleTrackRecord($record);
    }

    /**
     * A lap that leaves the boards here (rejected, or never replayed) counted
     * while it was pending, so it may have held the track record against a
     * slower lap verified in the meantime (seconds normally, days when the
     * worker was down): the lap that holds the record now gets its badge. A
     * failure here leaves the verdict alone.
     */
    private function settleTrackRecord(GameLapRecord $record): void
    {
        try {
            app(BadgeService::class)->awardTrackRecordHolders($record->track_slug);
        } catch (Throwable $e) {
            Log::warning('game: рекордът след отхвърлено преиграване гръмна', [
                'record' => $record->id,
                'error' => $e->getMessage(),
            ]);
        }
    }

    /**
     * Why an honestly replayed lap still goes to review, or null (W3.8, owner
     * answer D7-5). The replay proves the trace drives that lap, not that a
     * human drove it: a bot's trace replays as well as anyone's. Two signs
     * a human rarely gives, both against server-side numbers the client
     * cannot touch:
     *
     *  - fast_bot: faster than the official ghost file's fastBotMs (the
     *    analog autopilot at full pace, written by build-ghosts) by more
     *    than the margin. Skipped while the ghost has no fastBotMs.
     *  - p1_margin: faster than every other player's best on the track by
     *    more than the margin. Skipped on a board with nobody else on it, and
     *    for a lap that is not faster than the ghost file's Злато: on a board
     *    with a few slow times any good driver leads by seconds.
     *
     * Review is not a penalty: the lap counts on the boards at once.
     */
    private function reviewReason(GameLapRecord $record, int $lapMs): ?string
    {
        $ghost = $this->officialGhost($record->track_slug);
        $fastBotMs = self::positiveMs($ghost['fastBotMs'] ?? null);

        if ($fastBotMs !== null && $lapMs < $fastBotMs - (int) config('game.review.fast_bot_margin_ms', 1000)) {
            return 'fast_bot';
        }

        $goldMs = self::positiveMs($ghost['tiers']['gold']['lapMs'] ?? null);

        if ($goldMs !== null && $lapMs >= $goldMs) {
            return null;
        }

        $othersBest = GameLapRecord::query()
            ->counted()
            ->where('track_slug', $record->track_slug)
            ->where('user_id', '!=', $record->user_id)
            ->min('lap_ms');

        if ($othersBest !== null && $lapMs < (int) $othersBest - (int) config('game.review.p1_margin_ms', 2000)) {
            return 'p1_margin';
        }

        return null;
    }

    /**
     * public/game-ghosts/{slug}.json (C3), only a ghost built for this
     * SIM_VERSION: the times of another simulation are no measure. [] without one.
     *
     * @return array<array-key, mixed>
     */
    private function officialGhost(string $trackSlug): array
    {
        $path = public_path("game-ghosts/{$trackSlug}.json");

        if (! is_file($path)) {
            return [];
        }

        try {
            $ghost = json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return [];
        }

        return is_array($ghost) && (int) ($ghost['v'] ?? 0) === (int) config('game.sim_version', 3) ? $ghost : [];
    }

    private static function positiveMs(mixed $value): ?int
    {
        return is_numeric($value) && (int) $value > 0 ? (int) $value : null;
    }
}
