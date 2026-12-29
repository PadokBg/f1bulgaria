<?php

declare(strict_types=1);

namespace App\Services\Mail;

use App\Models\DeferredMail;
use App\Models\NewsletterSubscriber;
use App\Models\User;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use Illuminate\Mail\Mailable;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Масовите писма, които не се събраха в дневния лимит на доставчика.
 *
 * Отлагането е в базата, а не в опашката: опашката зависи от worker-а, а
 * той вече е стоял мъртъв с дни (виж SendsBulkMail). Тук писмата чакат в
 * `deferred_mails` и ги праща padok:send-mail-backlog от крона, същият
 * механизъм, който пуска и самите вълни.
 */
class MailBacklog
{
    /** След толкова грешки, които не са заради лимита, писмото се изоставя. */
    public const MAX_ATTEMPTS = 3;

    public function __construct(
        private readonly MailQuota $quota,
        private readonly BulkMailer $mailer,
    ) {}

    /**
     * Отлага писмото за следващия ден. Връща false, ако дотогава писмото би
     * изгубило смисъл (`$expiresAt` идва преди следващия прозорец): такова
     * писмо не се пази изобщо.
     */
    public function defer(User|string $to, Mailable $mail, ?CarbonInterface $expiresAt = null): bool
    {
        $notBefore = $this->quota->nextWindowStart();

        if ($expiresAt !== null && $expiresAt->lessThanOrEqualTo($notBefore)) {
            return false;
        }

        DeferredMail::create([
            'campaign' => class_basename($mail),
            'user_id' => $to instanceof User ? $to->id : null,
            'email' => is_string($to) ? $to : null,
            // base64, защото serialize() слага нулеви байтове пред protected/private свойствата.
            'payload' => base64_encode(serialize($mail)),
            'not_before' => $notBefore,
            // Колоната е в UTC, а Eloquent записва часа в зоната на самия обект:
            // срок в софийско време иначе би се изместил с два-три часа.
            'expires_at' => $expiresAt === null ? null : CarbonImmutable::instance($expiresAt)->utc(),
        ]);

        return true;
    }

    /**
     * Праща дошлите на ред писма, докато има място в дневния лимит. Най-старите
     * първо, за да не изпреварва днешното отложено вчерашното.
     *
     * @return array{sent: int, dropped: int, failed: int, waiting: int}
     */
    public function deliverDue(): array
    {
        $outcome = ['sent' => 0, 'dropped' => 0, 'failed' => 0, 'waiting' => 0];

        $due = DeferredMail::query()
            ->pending()
            ->where('not_before', '<=', now())
            ->orderBy('not_before')
            ->orderBy('id')
            ->get();

        foreach ($due as $deferred) {
            $result = $this->deliver($deferred);

            // Няма място в никоя поща: останалите чакат следващия ден.
            if ($result === 'quota') {
                break;
            }

            $outcome[$result]++;
        }

        $outcome['waiting'] = DeferredMail::query()->pending()->count();

        return $outcome;
    }

    /**
     * @return 'sent'|'dropped'|'failed'|'quota'
     */
    private function deliver(DeferredMail $deferred): string
    {
        if ($deferred->expires_at !== null && $deferred->expires_at->isPast()) {
            return $this->drop($deferred, DeferredMail::DROP_EXPIRED);
        }

        $recipient = $this->recipient($deferred);

        if ($recipient === null) {
            return $this->drop($deferred, DeferredMail::DROP_UNSUBSCRIBED);
        }

        $mail = $this->unpack($deferred);

        if ($mail === null) {
            return $this->drop($deferred, DeferredMail::DROP_UNREADABLE);
        }

        try {
            if (! $this->mailer->send($recipient, $mail)) {
                return 'quota';
            }
        } catch (Throwable $exception) {
            // Едната поща го отказа, а другата днес няма място. Не е изчерпан
            // опит: иначе повреда за няколко часа би изхвърлила здрави писма.
            if ($exception instanceof BulkMailUndelivered && $exception->worthRetrying) {
                Log::warning("Отложено писмо #{$deferred->id} не мина и този час: ".$exception->getMessage());

                return 'failed';
            }

            return $this->recordFailure($deferred, $exception);
        }

        $deferred->forceFill(['sent_at' => now(), 'payload' => null])->save();

        return 'sent';
    }

    /**
     * Получателят към днешна дата: спрелият имейлите или баннатият, докато
     * писмото е чакало, не го получава.
     */
    private function recipient(DeferredMail $deferred): User|string|null
    {
        if ($deferred->user_id !== null) {
            $user = $deferred->user;

            if ($user === null || $user->banned_at !== null || $user->email_opt_out_at !== null) {
                return null;
            }

            return $user;
        }

        $email = (string) $deferred->email;

        // Абонат без акаунт, който се е отписал, докато писмото е чакало.
        // Адрес без абонамент (напр. админски) просто получава писмото.
        $unsubscribed = NewsletterSubscriber::query()
            ->where('email', $email)
            ->whereNotNull('unsubscribed_at')
            ->exists();

        return $email === '' || $unsubscribed ? null : $email;
    }

    private function unpack(DeferredMail $deferred): ?Mailable
    {
        try {
            $mail = unserialize(base64_decode((string) $deferred->payload, true) ?: '');
        } catch (Throwable $exception) {
            Log::warning("Отложено писмо #{$deferred->id} не може да се прочете: ".$exception->getMessage());

            return null;
        }

        return $mail instanceof Mailable ? $mail : null;
    }

    /**
     * @return 'dropped'
     */
    private function drop(DeferredMail $deferred, string $reason): string
    {
        $deferred->forceFill([
            'dropped_at' => now(),
            'drop_reason' => $reason,
            'payload' => null,
        ])->save();

        return 'dropped';
    }

    /**
     * @return 'failed'|'dropped'
     */
    private function recordFailure(DeferredMail $deferred, Throwable $exception): string
    {
        $address = $deferred->user?->email ?? $deferred->email ?? '?';
        Log::warning("Отложено писмо #{$deferred->id} до {$address} се провали: ".$exception->getMessage());

        $deferred->attempts++;
        $deferred->last_error = mb_substr($exception->getMessage(), 0, 1000);
        $deferred->save();

        if ($deferred->attempts >= self::MAX_ATTEMPTS) {
            return $this->drop($deferred, DeferredMail::DROP_FAILED);
        }

        return 'failed';
    }
}
