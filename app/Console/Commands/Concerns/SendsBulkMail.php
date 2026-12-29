<?php

declare(strict_types=1);

namespace App\Console\Commands\Concerns;

use App\Models\User;
use App\Services\Mail\MailBacklog;
use App\Services\Mail\MailQuota;
use Carbon\CarbonInterface;
use Illuminate\Mail\Mailable;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Throwable;

/**
 * Изпраща бюлетините СИНХРОННО, не през опашката.
 *
 * ЗАЩО: командите маркират кръга в `newsletter_sends` ПРЕДИ да пуснат
 * писмата. С `->queue()` и мъртъв worker това значи „изпратено" в базата и
 * нула писма в пощите — тихо, без грешка, без втори опит, защото
 * дедупликацията после отказва повторение. Точно това се случи на
 * 06.09.2026: worker-ът беше спрял и рекапът щеше да изчезне в нищото.
 *
 * При 40 получателя опашката не купува нищо — четиридесет писма отнемат
 * около половин минута — а носи цял клас тихи откази. Синхронното пращане
 * ги маха: приключи ли командата, писмата са тръгнали.
 *
 * Всеки получател е в собствен try/catch. Без него един лош адрес би
 * прекъснал цикъла и останалите нямаше да получат нищо — точно предимството
 * на опашката, което не бива да губим.
 *
 * Дневен лимит (от 06.12.2026, безплатният план на Resend: 100 на ден):
 * каквото не се събира днес, не се праща към сигурен отказ, а чака в
 * `deferred_mails` за следващия ден (MailQuota, MailBacklog). Пак без
 * опашка: отложените ги праща кронът с padok:send-mail-backlog.
 *
 * Броячът и отлагането не бива да спират вълната: ако базата за тях откаже
 * (напр. по време на deploy, преди миграцията), писмото тръгва както преди,
 * а грешка при отлагане засяга само този получател.
 */
trait SendsBulkMail
{
    protected int $mailFailures = 0;

    protected int $mailSent = 0;

    protected int $mailDeferred = 0;

    protected int $mailExpired = 0;

    private bool $mailQuotaUnreadableLogged = false;

    /**
     * @param  User|string  $to  получател (User модел или имейл низ)
     * @param  CarbonInterface|null  $expiresAt  след този момент писмото е безсмислено
     *                                           (подсещане след крайния срок, „на живо" след
     *                                           състезанието): такова не се отлага за утре
     * @return bool true, ако писмото е тръгнало или чака за утре
     */
    protected function sendMail(User|string $to, Mailable $mail, ?CarbonInterface $expiresAt = null): bool
    {
        $quota = app(MailQuota::class);

        if ($this->bulkAllowanceLeft($quota) < 1) {
            return $this->deferMail($to, $mail, $expiresAt);
        }

        // Копие ПРЕДИ опита: неуспешното пращане вече е попълнило адресата и
        // заглавките в $mail, а отложеното писмо трябва да тръгне чисто.
        $untouched = clone $mail;

        try {
            Mail::to($to)->send($mail);
            $this->mailSent++;

            return true;
        } catch (Throwable $e) {
            if (MailQuota::isQuotaRefusal($e)) {
                $this->markQuotaExhausted($quota);

                return $this->deferMail($to, $untouched, $expiresAt);
            }

            $this->mailFailures++;

            Log::warning("Писмо до {$this->mailAddress($to)} се провали: ".$e->getMessage());

            return false;
        }
    }

    /** Кратък отчет накрая — иначе провалите остават само в лога. */
    protected function reportMailOutcome(): void
    {
        $this->info("Изпратени писма: {$this->mailSent}");

        if ($this->mailDeferred > 0) {
            $deferred = "Отложени заради дневния лимит на пощата: {$this->mailDeferred}. Тръгват утре от "
                .MailQuota::RESUME_HOUR.':00 ч. (padok:send-mail-backlog).';

            $this->warn($deferred);
            Log::info("{$this->getName()}: {$deferred}");
        }

        if ($this->mailExpired > 0) {
            $expired = "Не са пратени заради дневния лимит, а утре вече нямат смисъл: {$this->mailExpired}.";

            $this->warn($expired);
            Log::warning("{$this->getName()}: {$expired}");
        }

        if ($this->mailFailures > 0) {
            $this->warn("Неуспешни: {$this->mailFailures} (виж laravel.log)");
        }
    }

    private function deferMail(User|string $to, Mailable $mail, ?CarbonInterface $expiresAt): bool
    {
        try {
            $deferred = app(MailBacklog::class)->defer($to, $mail, $expiresAt);
        } catch (Throwable $e) {
            $this->mailFailures++;
            Log::warning("Писмо до {$this->mailAddress($to)} не можа да се отложи: ".$e->getMessage());

            return false;
        }

        if ($deferred) {
            $this->mailDeferred++;

            return true;
        }

        $this->mailExpired++;

        return false;
    }

    /**
     * Колко масови писма могат да тръгнат още днес. Не се ли чете броячът,
     * писмото тръгва: отказът на доставчика остава втората защита.
     */
    private function bulkAllowanceLeft(MailQuota $quota): int
    {
        try {
            return $quota->bulkAllowanceLeft();
        } catch (Throwable $e) {
            if (! $this->mailQuotaUnreadableLogged) {
                $this->mailQuotaUnreadableLogged = true;
                Log::warning("{$this->getName()}: дневният брояч на писмата не се чете, пращаме без него: ".$e->getMessage());
            }

            return PHP_INT_MAX;
        }
    }

    private function markQuotaExhausted(MailQuota $quota): void
    {
        try {
            $quota->markExhausted();
        } catch (Throwable $e) {
            Log::warning("{$this->getName()}: изчерпаният лимит не можа да се запише: ".$e->getMessage());
        }
    }

    private function mailAddress(User|string $to): string
    {
        return is_string($to) ? $to : (string) $to->email;
    }
}
