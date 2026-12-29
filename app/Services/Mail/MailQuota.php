<?php

declare(strict_types=1);

namespace App\Services\Mail;

use App\Models\MailDailyUsage;
use Carbon\CarbonImmutable;
use Resend\Exceptions\ErrorException as ResendErrorException;
use Throwable;

/**
 * Дневният лимит на доставчика: на безплатния план Resend приема 100 писма
 * на ден, а над тях отказва и НЕ ги праща по-късно.
 *
 * Брои всяко прието писмо (CountSentMail слуша MessageSent) и казва на
 * масовите писма колко още могат да тръгнат днес. Масовите спират на
 * `daily_cap − bulk_reserve`: резервът остава за писмата, които не могат да
 * чакат до утре (потвърждение на имейл, нова парола, отчетът към админа).
 *
 * Денят е по UTC, защото така брои Resend. Броенето тук е първата защита;
 * втората е отказът на самия доставчик: разпознае ли го isQuotaRefusal(),
 * денят се маркира като изчерпан и всичко останало се отлага за утре.
 */
class MailQuota
{
    /**
     * Отложените писма тръгват от този час (софийско) на следващия ден по UTC.
     * Сутрешните вълни (куиз, preview) тръгват в същия час, но кронът пуска
     * padok:send-mail-backlog преди тях (виж routes/console.php): вчерашното
     * писмо минава пред днешното, вместо да чака още един ден.
     */
    public const RESUME_HOUR = 9;

    /** Отказите на Resend, които значат „лимитът свърши", а не „писмото е лошо". */
    private const QUOTA_ERRORS = ['daily_quota_exceeded', 'monthly_quota_exceeded'];

    public function isLimited(): bool
    {
        return $this->dailyCap() > 0;
    }

    /** Колко масови писма могат да тръгнат още днес. */
    public function bulkAllowanceLeft(): int
    {
        $usage = $this->usageToday();

        // Отказът на доставчика важи и без таван в настройките (напр. месечният
        // лимит на платен план): след него днес масови писма не тръгват.
        if ($usage?->exhausted_at !== null) {
            return 0;
        }

        if (! $this->isLimited()) {
            return PHP_INT_MAX;
        }

        $bulkCap = max(0, $this->dailyCap() - $this->bulkReserve());

        return max(0, $bulkCap - ($usage?->sent ?? 0));
    }

    public function sentToday(): int
    {
        return $this->usageToday()?->sent ?? 0;
    }

    /** Отбелязва писма, които доставчикът е приел (по един за всеки получател). */
    public function record(int $recipients): void
    {
        if ($recipients < 1) {
            return;
        }

        $this->usageRowForToday()->increment('sent', $recipients);
    }

    /** Доставчикът отказа заради лимита: днес масови писма повече не тръгват. */
    public function markExhausted(): void
    {
        $usage = $this->usageRowForToday();

        if ($usage->exhausted_at === null) {
            $usage->forceFill(['exhausted_at' => now()])->save();
        }
    }

    /**
     * Кога може да тръгне писмо, отложено сега: на следващия ден по UTC
     * (тогава доставчикът нулира лимита), в RESUME_HOUR софийско време.
     * 09:00 софийско е 06:00 или 07:00 UTC, тоест винаги в същия UTC ден.
     */
    public function nextWindowStart(): CarbonImmutable
    {
        $nextUtcDay = CarbonImmutable::now('UTC')->addDay()->toDateString();

        return CarbonImmutable::parse(
            sprintf('%s %02d:00', $nextUtcDay, self::RESUME_HOUR),
            'Europe/Sofia',
        )->utc();
    }

    /**
     * Дали грешката е отказ заради лимита. Транспортът на Laravel обвива
     * грешката на Resend в TransportException, затова се гледа цялата верига.
     */
    public static function isQuotaRefusal(Throwable $exception): bool
    {
        for ($cause = $exception; $cause !== null; $cause = $cause->getPrevious()) {
            if ($cause instanceof ResendErrorException && in_array(self::errorType($cause), self::QUOTA_ERRORS, true)) {
                return true;
            }

            // Резерв, ако клиентът на Resend някога изгуби типа на грешката:
            // съобщенията за двата лимита са единствените със „quota" в тях.
            if (str_contains(mb_strtolower($cause->getMessage()), 'sending quota')) {
                return true;
            }
        }

        return false;
    }

    private static function errorType(ResendErrorException $exception): string
    {
        try {
            return $exception->getErrorType();
        } catch (Throwable) {
            return '';
        }
    }

    private function usageToday(): ?MailDailyUsage
    {
        return MailDailyUsage::query()->where('day', $this->today())->first();
    }

    private function usageRowForToday(): MailDailyUsage
    {
        // firstOrCreate минава през createOrFirst, когато реда го няма: две
        // писма в първата секунда на деня не могат да създадат два реда.
        return MailDailyUsage::query()->firstOrCreate(['day' => $this->today()], ['sent' => 0]);
    }

    private function today(): string
    {
        return CarbonImmutable::now('UTC')->toDateString();
    }

    private function dailyCap(): int
    {
        return (int) config('mail.daily_cap', 0);
    }

    private function bulkReserve(): int
    {
        return max(0, (int) config('mail.bulk_reserve', 0));
    }
}
