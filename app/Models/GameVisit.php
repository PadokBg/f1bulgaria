<?php

declare(strict_types=1);

namespace App\Models;

use Database\Factories\GameVisitFactory;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Prunable;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Carbon;

/**
 * Едно отваряне на играта (view) или гост-„Карай" (start). За регистрирани
 * стартовете са в game_sessions; тук за тях остават само отварянията.
 *
 * A guest's page load may also report how far it got on one track: the end
 * of sector 1 and a finished lap (guests only — a registered player's
 * progress is already in game_sessions, so it is never counted twice), and a
 * share (anyone — nothing else records it). The page sends each at most once
 * per page load and track.
 *
 * Since W4.18 a page load also reports what it did on a track besides
 * driving (ACTION_KINDS, anyone), and two kinds carry `data`: a guest's start
 * (how long the load took, then the first minute's numbers) and a clip (what
 * became of it). Nothing else is stored there: numbers and fixed words only.
 *
 * @property int $id
 * @property string $visitor_key
 * @property int|null $user_id
 * @property string $kind
 * @property string $device
 * @property string|null $track_slug
 * @property string|null $src
 * @property string|null $utm_source
 * @property string|null $utm_medium
 * @property string|null $utm_campaign
 * @property string|null $utm_content
 * @property string|null $landing
 * @property string|null $in_app
 * @property array<string, int|string>|null $data
 * @property Carbon $created_at
 */
class GameVisit extends Model
{
    /** @use HasFactory<GameVisitFactory> */
    use HasFactory, Prunable;

    /** Статистиката гледа до 30 дни назад; година е достатъчна за сравнение по сезони. */
    public const RETENTION_DAYS = 365;

    public const KIND_VIEW = 'view';

    public const KIND_START = 'start';

    /** The guest crossed the end of sector 1 (a third of the lap). */
    public const KIND_SECTOR1 = 'sector1';

    /** The guest finished a lap, valid or not. */
    public const KIND_LAP = 'lap';

    /** Someone shared a result from the game. */
    public const KIND_SHARE = 'share';

    /** The page was left while the game was still loading. */
    public const KIND_ABANDON = 'abandon';

    /** A replay of a run was started. */
    public const KIND_REPLAY = 'replay';

    /** A clip was recorded; `data.outcome` says what became of it. */
    public const KIND_CLIP = 'clip';

    /** A photo was taken. */
    public const KIND_PHOTO = 'photo';

    /** A Story image was shared. */
    public const KIND_STORY = 'story';

    /**
     * Every kind the page may report. The column is 8 characters wide.
     *
     * @var list<string>
     */
    public const KINDS = [
        self::KIND_VIEW, self::KIND_START, self::KIND_SECTOR1, self::KIND_LAP, self::KIND_SHARE,
        self::KIND_ABANDON, self::KIND_REPLAY, self::KIND_CLIP, self::KIND_PHOTO, self::KIND_STORY,
    ];

    /**
     * The funnel steps after a start, recorded through GameVisitRecorder::step().
     *
     * @var list<string>
     */
    public const STEP_KINDS = [self::KIND_SECTOR1, self::KIND_LAP, self::KIND_SHARE];

    /**
     * What a page load did on a track besides driving (W4.18), recorded
     * through GameVisitRecorder::step() like the funnel steps. Anyone's, like
     * the share: a player's game_sessions knows none of them.
     *
     * @var list<string>
     */
    public const ACTION_KINDS = [self::KIND_ABANDON, self::KIND_REPLAY, self::KIND_CLIP, self::KIND_PHOTO, self::KIND_STORY];

    /**
     * Kinds about one track: the request must name it.
     *
     * @var list<string>
     */
    public const TRACK_KINDS = [
        self::KIND_START, self::KIND_SECTOR1, self::KIND_LAP, self::KIND_SHARE,
        self::KIND_ABANDON, self::KIND_REPLAY, self::KIND_CLIP, self::KIND_PHOTO, self::KIND_STORY,
    ];

    /**
     * Kinds a signed-in player may not send: their attempts and progress are
     * in game_sessions, and the funnel keeps one source per population.
     *
     * @var list<string>
     */
    public const GUEST_ONLY_KINDS = [self::KIND_START, self::KIND_SECTOR1, self::KIND_LAP];

    /**
     * The link labels a visit may carry, with their column lengths. `src` is
     * an internal placement (home, race, prediction…); the `utm_*` labels are
     * for everything outside the site (mails, Telegram, shares, ads).
     *
     * @var array<string, int>
     */
    public const ATTRIBUTION_LABELS = [
        'src' => 32,
        'utm_source' => 32,
        'utm_medium' => 32,
        'utm_campaign' => 64,
        'utm_content' => 32,
    ];

    /**
     * The one label reports group by: an external campaign wins over an
     * internal placement. Kept in SQL so reports can group without loading rows.
     */
    public const SOURCE_SQL = 'COALESCE(utm_source, src)';

    /** What became of a clip: shared, downloaded, or it could not be recorded or shared. */
    public const CLIP_OUTCOMES = ['shared', 'downloaded', 'failed'];

    /**
     * A guest start's load numbers, in ms: click → ready, the warm-up, and
     * from Resource Timing the Game chunk, the car model and the textures.
     *
     * @var list<string>
     */
    public const LOAD_KEYS = ['load_ms', 'warmup_ms', 'chunk_ms', 'glb_ms', 'tex_ms'];

    /**
     * The first 60 s of driving: programs compiled, the longest frame and the
     * quality steps. The page posts them later, as a start that carries only
     * these keys, and they are filled into the start already recorded.
     *
     * @var list<string>
     */
    public const FIRST_MINUTE_KEYS = ['programs', 'long_frame_ms', 'stage_changes'];

    /**
     * Range and rounding step of every number above. A signed-in player's
     * session events carry the same numbers (StoreGameSessionEventsRequest),
     * so both sides read them from here.
     *
     * @var array<string, array{max: int, step: int}>
     */
    public const NUMBER_LIMITS = [
        'load_ms' => ['max' => 600_000, 'step' => 100],
        'warmup_ms' => ['max' => 600_000, 'step' => 100],
        'chunk_ms' => ['max' => 600_000, 'step' => 100],
        'glb_ms' => ['max' => 600_000, 'step' => 100],
        'tex_ms' => ['max' => 600_000, 'step' => 100],
        'programs' => ['max' => 2_000, 'step' => 1],
        'long_frame_ms' => ['max' => 10_000, 'step' => 10],
        'stage_changes' => ['max' => 50, 'step' => 1],
    ];

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = [
        'visitor_key',
        'user_id',
        'kind',
        'device',
        'track_slug',
        'src',
        'utm_source',
        'utm_medium',
        'utm_campaign',
        'utm_content',
        'landing',
        'in_app',
        'data',
        'created_at',
    ];

    /**
     * The `data` keys a visit of this kind may carry; any other kind carries none.
     *
     * @return list<string>
     */
    public static function dataKeys(string $kind): array
    {
        return match ($kind) {
            self::KIND_START => [...self::LOAD_KEYS, ...self::FIRST_MINUTE_KEYS],
            self::KIND_CLIP => ['outcome'],
            default => [],
        };
    }

    /**
     * Rounds every number of NUMBER_LIMITS to its step (load times to 100 ms,
     * the longest frame to 10 ms), so the stored values stay coarse whatever
     * the client sent. Only a number inside its range is touched; anything
     * else is left as it came, for the validation rules to refuse.
     *
     * @param  array<array-key, mixed>  $data
     * @return array<array-key, mixed>
     */
    public static function coarseNumbers(array $data): array
    {
        foreach (self::NUMBER_LIMITS as $key => $limit) {
            $value = $data[$key] ?? null;

            if ((is_int($value) || is_float($value) || (is_string($value) && is_numeric($value))) && $value >= 0 && $value <= $limit['max']) {
                $data[$key] = (int) (round((float) $value / $limit['step']) * $limit['step']);
            }
        }

        return $data;
    }

    /** @return array<string, string> */
    protected function casts(): array
    {
        return ['created_at' => 'datetime', 'data' => 'array'];
    }

    /** @return Builder<static> */
    public function prunable(): Builder
    {
        return static::query()->where('created_at', '<', now()->subDays(self::RETENTION_DAYS));
    }

    /** @return BelongsTo<User, $this> */
    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
