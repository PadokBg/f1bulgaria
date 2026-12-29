<?php

declare(strict_types=1);

namespace App\Services\Game;

use App\Models\GameFailure;
use App\Models\GameSession;
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\RateLimiter;
use Throwable;

/**
 * Stores what the failure beacon reports. It counts the same people as
 * GameVisitRecorder (same daily visitor hash, same admin and bot filter) and,
 * like it, never breaks the page: a database error is logged and swallowed,
 * because the player is already looking at a failure and the beacon must not
 * add a second one. The one difference: while the game is locked the admins'
 * failures count, because then nobody else can open it, and the phones they
 * try are what the lock is for.
 */
class GameFailureRecorder
{
    /**
     * Rows per visitor per Sofia day. A healthy page reports a handful at
     * most; a client stuck in a retry loop must not fill the table.
     */
    public const DAILY_CAP = 50;

    /**
     * Rows per Sofia day for the whole site. The table is open to guests and
     * the per-visitor cap is keyed on IP + user agent, so rotating the user
     * agent gets around it; this is the ceiling nobody gets around. Far above
     * any real day (a white-screen wave on one phone model is dozens).
     */
    public const GLOBAL_DAILY_CAP = 5000;

    private const INTEGER_CONTEXT = ['viewport_width', 'viewport_height', 'max_textures', 'canvas_width', 'canvas_height', 'rebuild_ms'];

    private const BOOLEAN_CONTEXT = ['low_power', 'webgl2', 'fullscreen', 'visible'];

    public function __construct(
        private readonly GameVisitRecorder $visits,
        private readonly GameAccess $access,
    ) {}

    /**
     * @param  array<string, mixed>  $data  StoreGameFailureRequest::validated()
     */
    public function record(Request $request, array $data): void
    {
        $isCountable = $this->access->isAnnounced()
            ? ! $this->visits->isBot($request)
            : $this->visits->isCountable($request);

        if (! $isCountable) {
            return;
        }

        /** @var User|null $user */
        $user = $request->user();

        try {
            $visitorKey = $this->visits->visitorKey($request);
            $today = GameFailure::query()
                ->where('visitor_key', $visitorKey)
                ->where('created_at', '>=', now('Europe/Sofia')->startOfDay()->utc())
                ->count();

            if ($today >= self::DAILY_CAP || $this->overGlobalCap()) {
                return;
            }

            GameFailure::query()->create([
                'visitor_key' => $visitorKey,
                'user_id' => $user?->id,
                'game_session_id' => $this->sessionId($user, $data['stage'], $data['session_client_id'] ?? null),
                'stage' => $data['stage'],
                'reason' => $data['reason'],
                'recovery' => $data['recovery'],
                'device' => $data['device'],
                'mode' => $data['mode'] ?? null,
                'track_slug' => $data['track'] ?? null,
                'detail' => GameFailure::safeDetail($data['detail'] ?? null),
                'attempt' => (int) ($data['attempt'] ?? 1),
                'elapsed_ms' => isset($data['elapsed_ms']) ? (int) $data['elapsed_ms'] : null,
                'context' => $this->normalizeContext((array) ($data['context'] ?? [])),
                'created_at' => now(),
            ]);
        } catch (Throwable $e) {
            Log::warning('Сривът на играта не се записа: '.$e->getMessage());
        }
    }

    /**
     * Counts this report against the site-wide daily ceiling. The counter is
     * keyed by the Sofia date, so it restarts at local midnight like the
     * per-visitor cap; the warning is logged once, on the first report over.
     */
    private function overGlobalCap(): bool
    {
        $sofiaNow = now('Europe/Sofia');
        $hits = RateLimiter::hit('game-failures:'.$sofiaNow->toDateString(), $sofiaNow->copy()->endOfDay());

        if ($hits === self::GLOBAL_DAILY_CAP + 1) {
            Log::warning('Сривовете на играта удариха дневния таван от '.self::GLOBAL_DAILY_CAP.' записа; до полунощ не записваме нови.');
        }

        return $hits > self::GLOBAL_DAILY_CAP;
    }

    /**
     * Links the failure to a run only when that run belongs to the signed-in
     * user and the failure happened after „Карай". A guest never links: a
     * client id alone proves nothing about who sent it, and guest runs do not
     * exist yet (revisit if they are added). Before „Карай" the page may still
     * hold the previous, finished run, which has nothing to do with this one.
     */
    private function sessionId(?User $user, string $stage, ?string $clientId): ?int
    {
        if ($user === null || $clientId === null || ! in_array($stage, GameFailure::RUN_STAGES, true)) {
            return null;
        }

        $id = GameSession::query()
            ->where('user_id', $user->id)
            ->where('client_id', $clientId)
            ->value('id');

        return $id === null ? null : (int) $id;
    }

    /**
     * Validation lets numbers and booleans through as strings ("120", "1");
     * the JSON column stores real types so the admin and SQL can compare them.
     * Unknown (null) values are dropped instead of stored as noise.
     *
     * @param  array<string, mixed>  $context
     * @return array<string, bool|int|float|string>
     */
    private function normalizeContext(array $context): array
    {
        $normalized = [];

        foreach ($context as $key => $value) {
            if ($value === null) {
                continue;
            }

            $normalized[$key] = match (true) {
                in_array($key, self::INTEGER_CONTEXT, true) => (int) $value,
                in_array($key, self::BOOLEAN_CONTEXT, true) => filter_var($value, FILTER_VALIDATE_BOOLEAN),
                $key === 'pixel_ratio' => round((float) $value, 3),
                default => (string) $value,
            };
        }

        return $normalized;
    }
}
