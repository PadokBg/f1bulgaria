<?php

declare(strict_types=1);

namespace App\Models;

use Database\Factories\GameFailureFactory;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Prunable;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Carbon;

/**
 * One game failure reported by the browser (POST /game/failure): which step
 * failed, why, and what the page did about it. Guests included; a failure
 * before "Карай" has no game session to hang on, so this is its own table.
 *
 * @property int $id
 * @property string $visitor_key
 * @property int|null $user_id
 * @property int|null $game_session_id
 * @property string $stage
 * @property string $reason
 * @property string $recovery
 * @property string $device
 * @property string|null $mode
 * @property string|null $track_slug
 * @property string|null $detail
 * @property int $attempt
 * @property int|null $elapsed_ms
 * @property array<string, bool|int|float|string> $context
 * @property Carbon $created_at
 */
class GameFailure extends Model
{
    /** @use HasFactory<GameFailureFactory> */
    use HasFactory, Prunable;

    /** Same retention the privacy policy promises for the game's raw events. */
    public const RETENTION_DAYS = 90;

    /** Where in the page's life the failure happened, in order. */
    public const STAGES = ['load', 'probe', 'create', 'warmup', 'prestart', 'launch', 'driving', 'finished'];

    /** The failure classes resources/js/game/failureCopy.js classifies into. */
    public const REASONS = [
        'chunk_load_failed',
        'track_fetch_failed',
        'webgl2_unavailable',
        'webgl_blocked',
        'context_creation_failed',
        'context_lost',
        'shader_failed',
        'warmup_failed',
        'render_failed',
        'gl_error',
        'blank_frame',
        'frame_stall',
        'car_model_fallback',
        'unknown',
    ];

    /** What the page did about the failure (resources/js/game/recoveryPolicy.js). */
    public const RECOVERIES = ['none', 'reload_offered', 'auto_retry', 'safe_retry', 'rebuilt', 'blocked_wait', 'gave_up'];

    /**
     * GPU vendor family, mapped on the client from WEBGL_debug_renderer_info.
     * The raw renderer string never leaves the browser; Brave's "Brave"
     * placeholder arrives as `masked`.
     */
    public const GPU_FAMILIES = ['adreno', 'mali', 'powervr', 'apple', 'intel', 'nvidia', 'amd', 'software', 'masked', 'other', 'unknown'];

    public const ORIENTATIONS = ['portrait', 'landscape'];

    /**
     * Stages after „Карай", the only ones with a tracked run of their own.
     * Before them the page may still hold the previous, already finished run,
     * so a failure there must not be linked to it.
     */
    public const RUN_STAGES = ['launch', 'driving', 'finished'];

    /** Stored instead of a detail that looks identifying, so a client bug still shows up in SQL. */
    public const REDACTED_DETAIL = 'redacted';

    /**
     * A detail passes the request regex even when it is slugified free text.
     * These shapes are never one of our codes: hex ids (Blink's "VENDOR =
     * 0x8086, DEVICE = 0x…"), long digit runs, GPU or driver names (an ANGLE
     * renderer string) and sentences of four or more words. Four-digit runs
     * stay allowed for GL error enums (1280–1286).
     */
    private const IDENTIFYING_DETAIL = '/0x[0-9a-f]|\d{5,}|(?:^|[_:-])(?:angle|adreno|mali|immortalis|xclipse|powervr|apple|intel|nvidia|geforce|quadro|radeon|amd|qualcomm|samsung|swiftshader|llvmpipe|mesa|opengl|vulkan|direct3d|d3d|vendor|renderer)(?=$|[_:-]|\d)|(?:_[^_]*){3,}/';

    /** @var array<string, string> */
    public const STAGE_LABELS = [
        'load' => 'Зареждане',
        'probe' => 'Проверка на графиката',
        'create' => 'Създаване на графиката',
        'warmup' => 'Подготовка на графиката',
        'prestart' => 'Преди старта',
        'launch' => 'При „Карай"',
        'driving' => 'По време на каране',
        'finished' => 'След финала',
    ];

    /** @var array<string, string> */
    public const REASON_LABELS = [
        'chunk_load_failed' => 'Кодът на играта не се зареди',
        'track_fetch_failed' => 'Пистата не се зареди',
        'webgl2_unavailable' => 'Няма WebGL2',
        'webgl_blocked' => 'Браузърът блокира 3D графиката',
        'context_creation_failed' => '3D графиката не се създаде',
        'context_lost' => 'Изгубена 3D графика',
        'shader_failed' => 'Грешка в шейдър',
        'warmup_failed' => 'Неуспешна подготовка',
        'render_failed' => 'Грешка при рисуване',
        'gl_error' => 'Грешка на графичния драйвер',
        'blank_frame' => 'Празен кадър',
        'frame_stall' => 'Замръзнала картина',
        'car_model_fallback' => 'Резервен болид (padok-car.glb не се зареди)',
        'unknown' => 'Неизвестна причина',
    ];

    /** @var array<string, string> */
    public const RECOVERY_LABELS = [
        'none' => 'Без действие',
        'reload_offered' => 'Предложено презареждане',
        'auto_retry' => 'Автоматичен нов опит',
        'safe_retry' => 'Нов опит с по-лека графика',
        'rebuilt' => 'Графиката е пресъздадена',
        'blocked_wait' => 'Изчакване на блокировката',
        'gave_up' => 'Спряно',
    ];

    /** @var array<string, string> */
    public const GPU_FAMILY_LABELS = [
        'adreno' => 'Adreno',
        'mali' => 'Mali',
        'powervr' => 'PowerVR',
        'apple' => 'Apple',
        'intel' => 'Intel',
        'nvidia' => 'NVIDIA',
        'amd' => 'AMD',
        'software' => 'Софтуерно рендериране',
        'masked' => 'Скрит от браузъра',
        'other' => 'Друг',
        'unknown' => 'Неизвестен',
    ];

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = [
        'visitor_key',
        'user_id',
        'game_session_id',
        'stage',
        'reason',
        'recovery',
        'device',
        'mode',
        'track_slug',
        'detail',
        'attempt',
        'elapsed_ms',
        'context',
        'created_at',
    ];

    /** @return array<string, string> */
    protected function casts(): array
    {
        return [
            'context' => 'array',
            'attempt' => 'integer',
            'elapsed_ms' => 'integer',
            'created_at' => 'datetime',
        ];
    }

    /**
     * The detail code as it may be stored: unchanged when it looks like one of
     * our codes, REDACTED_DETAIL when it looks like hardware ids or error text.
     * Second guard behind the client, which must send codes only.
     */
    public static function safeDetail(?string $detail): ?string
    {
        if ($detail === null || $detail === '') {
            return null;
        }

        return preg_match(self::IDENTIFYING_DETAIL, $detail) === 1 ? self::REDACTED_DETAIL : $detail;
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

    /** @return BelongsTo<GameSession, $this> */
    public function gameSession(): BelongsTo
    {
        return $this->belongsTo(GameSession::class);
    }
}
