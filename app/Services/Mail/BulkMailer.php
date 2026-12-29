<?php

declare(strict_types=1);

namespace App\Services\Mail;

use App\Models\User;
use Illuminate\Container\Attributes\Scoped;
use Illuminate\Mail\Mailable;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Symfony\Component\Mailer\Exception\TransportExceptionInterface;
use Symfony\Component\Mailer\Exception\UnexpectedResponseException;
use Throwable;

/**
 * Праща едно масово писмо през първата поща, в която има място.
 *
 * Масовите писма имат своя поща (`mail.bulk_mailer`), за да не изяждат
 * лимита на обичайната (`mail.default`), през която вървят паролите и
 * отчетите. Свърши ли мястото в масовата или откаже ли тя, писмото минава
 * през обичайната, пак само до нейния резерв за единичните писма (MailQuota).
 *
 * Без `mail.bulk_mailer` пощата е една и всичко върви през нея.
 */
#[Scoped]
class BulkMailer
{
    /** След толкова поредни грешки масовата поща не се пробва повече в този пуск. */
    private const GIVE_UP_AFTER = 3;

    /** @var array<string, int> поредни грешки по поща */
    private array $failures = [];

    private bool $quotaUnreadableLogged = false;

    public function __construct(private readonly MailQuota $quota) {}

    /**
     * @return bool true, ако писмото е прието; false, ако днес няма място в никоя поща
     *
     * @throws BulkMailUndelivered когато поща е отказала писмото и никоя друга не го е приела
     */
    public function send(User|string $to, Mailable $mail): bool
    {
        $error = null;
        $reason = '';
        $untried = false;

        foreach ($this->mailers() as $mailer) {
            if ($this->isDown($mailer) || $this->allowanceLeft($mailer) < 1) {
                $untried = true;

                continue;
            }

            try {
                // Копие за всеки опит: неуспешното пращане вече е попълнило адресата
                // и заглавките, а следващата поща (или утрешният ден) иска чисто писмо.
                Mail::mailer($mailer)->to($to)->send(clone $mail);
                $this->failures[$mailer] = 0;

                return true;
            } catch (Throwable $exception) {
                if (MailQuota::isQuotaRefusal($exception)) {
                    $this->markExhausted($mailer);
                    $untried = true;

                    continue;
                }

                if ($this->mayHaveBeenDelivered($exception)) {
                    Log::warning("Пощата ({$mailer}) пое масово писмо, но не потвърди. Не го пращаме втори път: ".$this->reason($mailer, $exception));

                    return true;
                }

                $this->recordFailure($mailer, $exception);
                $error = $exception;
                $reason = $this->reason($mailer, $exception);
            }
        }

        if ($error !== null) {
            throw new BulkMailUndelivered($reason, $error, $untried);
        }

        return false;
    }

    /**
     * Първо масовата поща, после обичайната.
     *
     * @return list<string>
     */
    private function mailers(): array
    {
        return array_values(array_unique(array_filter([
            (string) config('mail.bulk_mailer'),
            (string) config('mail.default'),
        ])));
    }

    /** Само масовата: след обичайната няма накъде, затова тя се пробва за всеки. */
    private function isDown(string $mailer): bool
    {
        return $mailer !== config('mail.default') && ($this->failures[$mailer] ?? 0) >= self::GIVE_UP_AFTER;
    }

    private function recordFailure(string $mailer, Throwable $exception): void
    {
        $this->failures[$mailer] = ($this->failures[$mailer] ?? 0) + 1;

        if ($mailer === config('mail.default')) {
            return;
        }

        Log::warning("Масовата поща ({$mailer}) отказа писмо, пробваме през обичайната: ".$this->reason($mailer, $exception));

        if ($this->isDown($mailer)) {
            Log::error("Масовата поща ({$mailer}) отказа ".self::GIVE_UP_AFTER.' писма поред. До края на този пуск минаваме само през обичайната.');
        }
    }

    /**
     * Сървърът е поел писмото (354 на DATA), но връзката е прекъснала, преди да
     * потвърди. Може да го е приел, а второ пращане би стигнало до човека два
     * пъти. Изричен отказ (4xx, 5xx) не е такъв случай.
     */
    private function mayHaveBeenDelivered(Throwable $exception): bool
    {
        return $exception instanceof TransportExceptionInterface
            && ! $exception instanceof UnexpectedResponseException
            && str_contains($exception->getDebug(), '] < 354');
    }

    /** При грешен ключ Symfony пише потребителското име в съобщението, а при Mailjet то е самият API ключ. */
    private function reason(string $mailer, Throwable $exception): string
    {
        $username = (string) config("mail.mailers.{$mailer}.username");

        return $username === '' ? $exception->getMessage() : str_replace($username, '***', $exception->getMessage());
    }

    /**
     * Не се ли чете броячът (напр. по време на deploy, преди миграцията),
     * писмото тръгва: отказът на доставчика остава втората защита.
     */
    private function allowanceLeft(string $mailer): int
    {
        try {
            return $this->quota->bulkAllowanceLeft($mailer);
        } catch (Throwable $exception) {
            if (! $this->quotaUnreadableLogged) {
                $this->quotaUnreadableLogged = true;
                Log::warning('Дневният брояч на писмата не се чете, пращаме без него: '.$exception->getMessage());
            }

            return PHP_INT_MAX;
        }
    }

    private function markExhausted(string $mailer): void
    {
        try {
            $this->quota->markExhausted($mailer);
        } catch (Throwable $exception) {
            Log::warning('Изчерпаният лимит на пощата не можа да се запише: '.$exception->getMessage());
        }
    }
}
