<?php

declare(strict_types=1);

namespace App\Models;

use App\Services\Game\GameAccess;
use Database\Factories\GameLapRecordFactory;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * @property int $id
 * @property int $user_id
 * @property string $track_slug
 * @property int $lap_ms
 * @property int $sector1_ms
 * @property int $sector2_ms
 * @property int $sector3_ms
 * @property string|null $input_trace
 * @property int|null $sim_version
 * @property string|null $verify_status null (old, trusted) | pending | verified | review | rejected | error
 * @property int|null $verified_lap_ms
 * @property string|null $ghost_frames
 * @property int|null $lap_ticks
 * @property string|null $steer_class digital | analog | null
 * @property string|null $review_reason fast_bot | p1_margin | null
 * @property Carbon|null $flagged_at
 * @property Carbon|null $reviewed_at
 * @property bool $driven_locked driven by an admin while the game was locked (GameAccess)
 * @property Carbon|null $created_at
 * @property Carbon|null $updated_at
 */
class GameLapRecord extends Model
{
    /** @use HasFactory<GameLapRecordFactory> */
    use HasFactory;

    /**
     * Why a replayed lap went to review (W3.8). The labels are the admin's
     * (Filament, the daily report); players never see a reason.
     *
     * @var array<string, string>
     */
    public const REVIEW_REASON_LABELS = [
        'fast_bot' => 'По-бърза от най-бързия бот',
        'p1_margin' => 'Първо място с голяма преднина',
    ];

    /**
     * How the lap was steered, from the trace bytes (validate-lap.mjs
     * steerClass): digital = every byte on the 1/8 ladder. Informational
     * only, never a verdict: a script can write ladder bytes too.
     *
     * @var array<string, string>
     */
    public const STEER_CLASS_LABELS = [
        'digital' => 'Бутони или клавиши',
        'analog' => 'Аналогово (геймпад, наклон)',
    ];

    /** @var list<string> */
    protected $fillable = [
        'user_id',
        'track_slug',
        'lap_ms',
        'sector1_ms',
        'sector2_ms',
        'sector3_ms',
        'input_trace',
        'sim_version',
        'verify_status',
        'verified_lap_ms',
        'ghost_frames',
        'lap_ticks',
        'steer_class',
        'review_reason',
        'flagged_at',
        'reviewed_at',
        'driven_locked',
    ];

    /** @return array<string, string> */
    protected function casts(): array
    {
        return [
            'lap_ms' => 'integer',
            'sector1_ms' => 'integer',
            'sector2_ms' => 'integer',
            'sector3_ms' => 'integer',
            'sim_version' => 'integer',
            'verified_lap_ms' => 'integer',
            'lap_ticks' => 'integer',
            'flagged_at' => 'datetime',
            'reviewed_at' => 'datetime',
            'driven_locked' => 'boolean',
        ];
    }

    /**
     * The laps that count: on the boards, in the ranks, the records, the duels
     * and the badges. NULL is an old lap without a trace. 'pending' counts, so
     * a player sees himself at once, and so does 'review': that lap has been
     * replayed, only its badges and the weekly post wait for 'verified'.
     *
     * 'rejected' does not count, and neither does 'error': its replay failed
     * on our side, so nobody knows whether the time is true. It is replayed
     * again by itself (GameReplayRetryService) and counts from then on.
     *
     * A blocked player is on no board. His laps stay, so lifting the block
     * brings everything back.
     *
     * Laps an admin drove while the game was locked count only until it opens:
     * then nobody else sees a board, and he tests against real ones.
     *
     * @param  Builder<GameLapRecord>  $query
     * @return Builder<GameLapRecord>
     */
    public function scopeCounted(Builder $query): Builder
    {
        return $query
            ->where($query->qualifyColumn('sim_version'), (int) config('game.sim_version', 3))
            ->where(function (Builder $inner): void {
                $inner
                    ->whereNull($inner->qualifyColumn('verify_status'))
                    ->orWhereNotIn($inner->qualifyColumn('verify_status'), ['rejected', 'error']);
            })
            ->whereNotIn($query->qualifyColumn('user_id'), User::query()->whereNotNull('banned_at')->select('id'))
            ->unless(
                app(GameAccess::class)->isAnnounced(),
                fn (Builder $inner) => $inner->where($inner->qualifyColumn('driven_locked'), false),
            );
    }

    /**
     * Laps waiting for Йордан's decision or the 48 h auto-approval.
     *
     * @param  Builder<GameLapRecord>  $query
     * @return Builder<GameLapRecord>
     */
    public function scopeInReview(Builder $query): Builder
    {
        return $query->where($query->qualifyColumn('verify_status'), 'review');
    }

    /**
     * Everything but the laps in review: for what cannot be taken back yet
     * need not wait for 'verified', such as the track count of the game
     * badges. NULL and pending stay, as in counted(): 'review' is the
     * server's own evidence against a lap, a slow queue is not.
     *
     * @param  Builder<GameLapRecord>  $query
     * @return Builder<GameLapRecord>
     */
    public function scopeNotInReview(Builder $query): Builder
    {
        return $query->where(function (Builder $inner): void {
            $inner
                ->whereNull($inner->qualifyColumn('verify_status'))
                ->orWhere($inner->qualifyColumn('verify_status'), '!=', 'review');
        });
    }

    /**
     * The validator's steerClass (C2) if it is one we know, else null: the
     * JSON comes from a child process, so nothing in it is trusted blindly.
     */
    public static function steerClassOf(mixed $value): ?string
    {
        return is_string($value) && array_key_exists($value, self::STEER_CLASS_LABELS) ? $value : null;
    }

    /** When game:review-sweep approves this lap unless Йордан decides first. */
    public function autoApprovesAt(): ?Carbon
    {
        return $this->flagged_at?->copy()->addHours((int) config('game.review.auto_approve_hours', 48));
    }

    /**
     * Ghost frames (~90 KB a lap) are kept only on the user's best lap of the
     * track, and on laps still waiting in review (LB-A39): a lap in review is
     * on the boards and in the duels at once, but it does not cost the player
     * the ghost they had. If „Отхвърли“ turns it down, that ghost is theirs
     * again; once it is verified (the job, „Одобри“ or the sweep), this runs
     * again and the slower ghost goes.
     *
     * One locked step: choosing the best and clearing the rest must not
     * interleave with another validation of the same user and track
     * (ValidateGameLapJob's WithoutOverlapping guards only between workers).
     *
     * Laps from the locked game stay out of it on both sides: they stop
     * counting at the opening and must not have cost the player the ghost of
     * the lap that counts from then on.
     */
    public static function pruneGhostFrames(int $userId, string $trackSlug): void
    {
        DB::transaction(function () use ($userId, $trackSlug): void {
            $best = self::query()
                ->counted()
                ->notInReview()
                ->where('driven_locked', false)
                ->where('user_id', $userId)
                ->where('track_slug', $trackSlug)
                ->whereNotNull('ghost_frames')
                ->lockForUpdate()
                ->orderBy('lap_ms')
                ->orderByDesc('id')
                ->first(['id']);

            if ($best === null) {
                return;
            }

            self::query()
                ->notInReview()
                ->where('driven_locked', false)
                ->where('user_id', $userId)
                ->where('track_slug', $trackSlug)
                ->whereKeyNot($best->getKey())
                ->whereNotNull('ghost_frames')
                ->update(['ghost_frames' => null]);
        });
    }

    /** @return BelongsTo<User, $this> */
    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
