<?php

declare(strict_types=1);

namespace App\Jobs;

use App\Models\GameLapRecord;
use App\Services\Badges\BadgeService;
use App\Services\Game\NodeReplayRunner;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\Middleware\WithoutOverlapping;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Log;

/**
 * Преиграва записан вход през СЪЩАТА симулация като клиента (Node,
 * scripts/game/validate-lap.mjs) и отбелязва дали времето се възпроизвежда.
 *
 * The replay must be bit-exact with the browser: the simulation uses only
 * + − × / √ and dmath.js, never the engine's Math.sin/cos/tan/atan2, so
 * Chrome, Firefox, Safari and Node reach the same bits (dmath-selftest.mjs).
 * A divergence is never a few milliseconds; it is a different run.
 * Инфраструктурен проблем (няма node, счупен скрипт) дава 'error' и
 * обиколката ОСТАВА в класацията: не наказваме играч без доказателство.
 *
 * A reproduced lap that looks like a bot (reviewReason()) becomes 'review'
 * instead of 'verified': on the boards at once, badges and the Monday wrap
 * only after Йордан's „Одобри“ in Filament or game:review-sweep 48 h later.
 */
class ValidateGameLapJob implements ShouldQueue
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

    public int $timeout = 120;

    public int $tries = 2;

    public function __construct(public readonly int $recordId) {}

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
                ->expireAfter(180),
        ];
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
            $record->update(['verify_status' => 'error']);

            return;
        }

        $result = $runner->run('scripts/game/validate-lap.mjs', [
            'trackFile' => $trackFile,
            'trace' => $record->input_trace,
        ], $record->id);

        if ($result === null) {
            $record->update(['verify_status' => 'error']);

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
            } catch (\Throwable $e) {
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
     * A lap the replay rejects counted while it was pending, so it may have
     * held the track record against a slower lap verified in the meantime
     * (seconds normally, days when the worker was down): the lap that holds
     * the record now gets its badge. A failure here leaves the verdict alone.
     */
    private function settleTrackRecord(GameLapRecord $record): void
    {
        try {
            app(BadgeService::class)->awardTrackRecordHolders($record->track_slug);
        } catch (\Throwable $e) {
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
     *    more than the margin. Skipped on a board with nobody else on it.
     *
     * Review is not a penalty: the lap counts on the boards at once.
     */
    private function reviewReason(GameLapRecord $record, int $lapMs): ?string
    {
        $fastBotMs = $this->fastBotMs($record->track_slug);

        if ($fastBotMs !== null && $lapMs < $fastBotMs - (int) config('game.review.fast_bot_margin_ms', 1000)) {
            return 'fast_bot';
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
     * fastBotMs from public/game-ghosts/{slug}.json (C3), only from a ghost
     * built for this SIM_VERSION: another simulation's bot is no measure.
     */
    private function fastBotMs(string $trackSlug): ?int
    {
        $path = public_path("game-ghosts/{$trackSlug}.json");

        if (! is_file($path)) {
            return null;
        }

        try {
            $ghost = json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }

        if (
            ! is_array($ghost)
            || (int) ($ghost['v'] ?? 0) !== (int) config('game.sim_version', 3)
            || ! is_numeric($ghost['fastBotMs'] ?? null)
            || (int) $ghost['fastBotMs'] <= 0
        ) {
            return null;
        }

        return (int) $ghost['fastBotMs'];
    }
}
