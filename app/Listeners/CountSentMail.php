<?php

declare(strict_types=1);

namespace App\Listeners;

use App\Services\Mail\MailQuota;
use Illuminate\Mail\Events\MessageSent;
use Illuminate\Support\Facades\Log;
use Symfony\Component\Mime\Email;
use Throwable;

/**
 * Брои всяко прието от доставчика писмо срещу неговия дневен лимит: и
 * масовите, и единичните (потвърждения, пароли, отчети). Resend брои всеки
 * получател в To, Cc и Bcc поотделно, затова и тук.
 */
class CountSentMail
{
    public function __construct(private readonly MailQuota $quota) {}

    public function handle(MessageSent $event): void
    {
        // Писмото ВЕЧЕ е при доставчика. Грешка в броенето не бива да изглежда
        // като неуспешно пращане: отложените писма биха се пратили втори път.
        try {
            $this->quota->record($this->recipientCount($event), $event->data['mailer'] ?? null);
        } catch (Throwable $exception) {
            Log::warning('Писмото е пратено, но не е преброено в дневния лимит: '.$exception->getMessage());
        }
    }

    private function recipientCount(MessageSent $event): int
    {
        $message = $event->sent->getOriginalMessage();

        if (! $message instanceof Email) {
            return 1;
        }

        return max(1, count($message->getTo()) + count($message->getCc()) + count($message->getBcc()));
    }
}
