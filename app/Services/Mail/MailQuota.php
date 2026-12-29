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
 * масовите писма колко още могат да тръгнат днес. Всяка поща (mailer от
 * config/mail.php) има свой брояч; без име се разбира обичайната.
 *
 * - Обичайната (`mail.default`): масовите спират на `daily_cap − bulk_reserve`.
 *   Резервът остава за писмата, които не могат да чакат до утре (потвърждение
 *   на имейл, нова парола, отчетът към админа).
 * - Отделната за масови (`mail.bulk_mailer`): целият `bulk_daily_cap` е техен.
 *
 * Денят е по UTC, защото така брои Resend. Кога нулира Mailjet не е
 * потвърдено, затова и той се брои така. Броенето тук е първата защита;
 * втората е отказът на самия доставчик: разпознае ли го isQuotaRefusal(),
 * денят на тази поща се маркира като изчерпан.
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

    public function isLimited(?string $mailer = null): bool
    {
        return $this->dailyCap($mailer) > 0;
    }

    /** Колко масови писма могат да тръгнат още днес през тази поща. */
    public function bulkAllowanceLeft(?string $mailer = null): int
    {
        $usage = $this->usageToday($mailer);

        // Отказът на доставчика важи и без таван в настройките (напр. месечният
        // лимит на платен план): след него днес масови писма не тръгват.
        if ($usage?->exhausted_at !== null) {
            return 0;
        }

        if (! $this->isLimited($mailer)) {
            return PHP_INT_MAX;
        }

        return max(0, $this->bulkCap($mailer) - ($usage?->sent ?? 0));
    }

    public function sentToday(?string $mailer = null): int
    {
        return $this->usageToday($mailer)?->sent ?? 0;
    }

    /**
     * Колко писма на ден поемат пощите общо, за дневния отчет. Нула значи без
     * таван. С една поща това е таванът на плана ѝ, както досега.
     */
    public function dailyCapacity(): int
    {
        $bulkMailer = (string) config('mail.bulk_mailer');

        if (! $this->isSeparateBulkMailer($bulkMailer)) {
            return $this->dailyCap();
        }

        if (! $this->isLimited() || ! $this->isLimited($bulkMailer)) {
            return 0;
        }

        return $this->bulkCap($bulkMailer) + $this->bulkCap();
    }

    /** Отбелязва писма, които доставчикът е приел (по един за всеки получател). */
    public function record(int $recipients, ?string $mailer = null): void
    {
        if ($recipients < 1) {
            return;
        }

        $this->usageRowForToday($mailer)->increment('sent', $recipients);
    }

    /** Доставчикът отказа заради лимита: днес през тази поща масови писма повече не тръгват. */
    public function markExhausted(?string $mailer = null): void
    {
        $usage = $this->usageRowForToday($mailer);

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

    private function usageToday(?string $mailer): ?MailDailyUsage
    {
        return MailDailyUsage::query()
            ->where('day', $this->today())
            ->where('mailer', $this->mailerName($mailer))
            ->first();
    }

    private function usageRowForToday(?string $mailer): MailDailyUsage
    {
        // firstOrCreate минава през createOrFirst, когато реда го няма: две
        // писма в първата секунда на деня не могат да създадат два реда.
        return MailDailyUsage::query()->firstOrCreate(
            ['day' => $this->today(), 'mailer' => $this->mailerName($mailer)],
            ['sent' => 0],
        );
    }

    private function mailerName(?string $mailer): string
    {
        return $mailer ?? (string) config('mail.default');
    }

    private function today(): string
    {
        return CarbonImmutable::now('UTC')->toDateString();
    }

    private function dailyCap(?string $mailer = null): int
    {
        return (int) config($this->isSeparateBulkMailer($mailer) ? 'mail.bulk_daily_cap' : 'mail.daily_cap', 0);
    }

    /** Мястото за масови писма. Резерв има само обичайната поща: единичните писма вървят през нея. */
    private function bulkCap(?string $mailer = null): int
    {
        $reserve = $this->isSeparateBulkMailer($mailer) ? 0 : max(0, (int) config('mail.bulk_reserve', 0));

        return max(0, $this->dailyCap($mailer) - $reserve);
    }

    private function isSeparateBulkMailer(?string $mailer): bool
    {
        return (string) $mailer !== '' && $mailer !== config('mail.default') && $mailer === config('mail.bulk_mailer');
    }
}
