<?php

declare(strict_types=1);

namespace App\Services\Game;

use App\Http\Requests\StoreGameVisitRequest;
use App\Models\GameVisit;
use App\Models\User;
use App\Support\InAppBrowser;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use InvalidArgumentException;
use Throwable;

/**
 * Брои кой влиза в играта — и гостите. Без бисквитка: посетителят е дневен
 * хеш (виж visitorKey), така че „уникални" значи „уникални за деня".
 * Записът никога не спира играта: при грешка в базата само логваме.
 *
 * Each row also carries where that page load came from (GameVisitAttribution,
 * read from the URL by the page) and the in-app browser (InAppBrowser, from
 * the user agent) — still without a cookie.
 *
 * W4.18: a row may also carry the request's validated `data` (a guest start's
 * load numbers, a clip's outcome). The controller passes no data, so it is
 * read from the StoreGameVisitRequest the recorder already receives.
 */
class GameVisitRecorder
{
    /**
     * Ботове, uptime монитори и preview-та на месинджъри не са хора, които
     * влизат (записът идва от JS, но филтърът е евтин и пази при headless).
     *
     * No bare "telegram" here: Telegram for Android's in-app browser appends
     * "Telegram-Android/…" to a normal Chrome WebView user agent, so it would
     * drop real players who open the game from the Padok channel. Telegram's
     * link-preview crawler ("TelegramBot (like TwitterBot)") is caught by "bot".
     */
    private const NOT_A_VISITOR = '/bot|crawl|spider|slurp|monitor|preview|headless|facebookexternalhit|whatsapp|curl|wget|python-requests/i';

    /** Таван на ред на посетител и вид за деня — срещу зациклил клиент или скрипт. */
    private const DAILY_CAP = 200;

    public function view(Request $request, string $device, ?GameVisitAttribution $attribution = null): void
    {
        $this->record($request, GameVisit::KIND_VIEW, null, $device, $attribution);
    }

    /**
     * A guest's attempt, with the load numbers the page sent. The page posts
     * the first minute's numbers 60 s later as a second start that names only
     * those keys: that post fills them into the start already recorded and
     * never counts as another attempt.
     */
    public function guestStart(Request $request, string $track, string $device, ?GameVisitAttribution $attribution = null): void
    {
        $data = $this->visitData($request);

        if ($this->isFirstMinuteOnly($data)) {
            $this->fillFirstMinute($request, $track, $data);

            return;
        }

        $this->record($request, GameVisit::KIND_START, $track, $device, $attribution, $data);
    }

    /**
     * A funnel step after the start (GameVisit::STEP_KINDS): the end of
     * sector 1, a finished lap or a share, on one track; or something the
     * page load did there (GameVisit::ACTION_KINDS), a clip with its outcome.
     * Same filters, cap and attribution as every other visit row.
     *
     * @throws InvalidArgumentException for a kind that is not a step
     */
    public function step(Request $request, string $kind, string $track, string $device, ?GameVisitAttribution $attribution = null): void
    {
        if (! in_array($kind, [...GameVisit::STEP_KINDS, ...GameVisit::ACTION_KINDS], true)) {
            throw new InvalidArgumentException("Not a game funnel step: {$kind}");
        }

        $this->record($request, $kind, $track, $device, $attribution, $this->visitData($request));
    }

    /**
     * Whether this request belongs to a real player worth counting: not the
     * admin (the owner tests all day) and not a bot. Shared with
     * GameFailureRecorder so visits and failures count the same people.
     */
    public function isCountable(Request $request): bool
    {
        /** @var User|null $user */
        $user = $request->user();

        return ! $user?->is_admin && ! $this->isBot($request);
    }

    public function isBot(Request $request): bool
    {
        return preg_match(self::NOT_A_VISITOR, (string) $request->userAgent()) === 1;
    }

    /**
     * @param  array<string, int|string|null>  $data  the validated `data`; null values are not stored
     */
    private function record(Request $request, string $kind, ?string $track, string $device, ?GameVisitAttribution $attribution, array $data = []): void
    {
        /** @var User|null $user */
        $user = $request->user();

        // Собственикът тества по цял ден — не е посетител.
        if (! $this->isCountable($request)) {
            return;
        }

        try {
            $key = $this->visitorKey($request);
            $today = GameVisit::query()
                ->where('visitor_key', $key)
                ->where('kind', $kind)
                ->where('created_at', '>=', now('Europe/Sofia')->startOfDay()->utc())
                ->count();

            if ($today >= self::DAILY_CAP) {
                return;
            }

            GameVisit::query()->create([
                'visitor_key' => $key,
                'user_id' => $user?->id,
                'kind' => $kind,
                'device' => $device,
                'track_slug' => $track,
                ...($attribution ?? GameVisitAttribution::none())->columns(),
                // 'none' for a regular browser: NULL is left to the rows
                // recorded before the field existed.
                'in_app' => InAppBrowser::detect($request->userAgent()),
                'data' => $this->withoutNulls($data) ?: null,
                'created_at' => now(),
            ]);
        } catch (Throwable $e) {
            Log::warning('Посещението на играта не се записа: '.$e->getMessage());
        }
    }

    /**
     * Fills the first minute's numbers into this visitor's latest start on
     * the track today that has load numbers (else the latest start), key by
     * key where that start has none yet. Without such
     * a start nothing is written: this post never adds a row.
     *
     * @param  array<string, int|string|null>  $data
     */
    private function fillFirstMinute(Request $request, string $track, array $data): void
    {
        $numbers = $this->withoutNulls(array_intersect_key($data, array_flip(GameVisit::FIRST_MINUTE_KEYS)));

        if ($numbers === [] || ! $this->isCountable($request)) {
            return;
        }

        try {
            $starts = GameVisit::query()
                ->where('visitor_key', $this->visitorKey($request))
                ->where('kind', GameVisit::KIND_START)
                ->where('track_slug', $track)
                ->where('created_at', '>=', now('Europe/Sofia')->startOfDay()->utc())
                ->latest('id')
                ->get(['id', 'data']);

            // The first minute describes the page load that has the load
            // numbers; a restart within it must not move them to a bare row.
            $loadKeys = array_flip(GameVisit::LOAD_KEYS);
            $start = $starts->first(fn (GameVisit $visit): bool => array_intersect_key($visit->data ?? [], $loadKeys) !== [])
                ?? $starts->first();

            $stored = $start?->data ?? [];
            $filled = $stored + $numbers;

            if ($start !== null && $filled !== $stored) {
                $start->update(['data' => $filled]);
            }
        } catch (Throwable $e) {
            Log::warning('Първата минута на гост-опита не се записа: '.$e->getMessage());
        }
    }

    /**
     * Whether a start's data names first-minute keys and no load key: the
     * page's 60-s post. Keys count even with null values.
     *
     * @param  array<string, int|string|null>  $data
     */
    private function isFirstMinuteOnly(array $data): bool
    {
        return array_intersect_key($data, array_flip(GameVisit::FIRST_MINUTE_KEYS)) !== []
            && array_intersect_key($data, array_flip(GameVisit::LOAD_KEYS)) === [];
    }

    /**
     * The validated `data` of a visit POST; only a StoreGameVisitRequest has any.
     *
     * @return array<string, int|string|null>
     */
    private function visitData(Request $request): array
    {
        return $request instanceof StoreGameVisitRequest ? $request->visitData() : [];
    }

    /**
     * @param  array<string, int|string|null>  $data
     * @return array<string, int|string>
     */
    private function withoutNulls(array $data): array
    {
        return array_filter($data, fn (mixed $value): bool => $value !== null);
    }

    /**
     * Дневен хеш: същият човек в същия ден = един ключ; утре — друг. Ключът
     * на приложението прави обръщането по речник безсмислено. Денят е
     * софийски — както прозорците в админа, иначе полунощ UTC (03:00 у нас)
     * би броила един човек два пъти в „днес".
     */
    public function visitorKey(Request $request): string
    {
        return hash('sha256', implode('|', [
            (string) config('app.key'),
            now('Europe/Sofia')->toDateString(),
            (string) $request->ip(),
            (string) $request->userAgent(),
        ]));
    }
}
