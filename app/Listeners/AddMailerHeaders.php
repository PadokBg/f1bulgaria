<?php

declare(strict_types=1);

namespace App\Listeners;

use Illuminate\Mail\Events\MessageSending;

/**
 * Заглавките, които даден доставчик иска на всяко писмо (`headers` към
 * пощата в config/mail.php). При Mailjet те спират следенето на отваряния и
 * кликове, което иначе е включено: политиката за поверителност обещава, че
 * не следим читателите.
 */
class AddMailerHeaders
{
    public function handle(MessageSending $event): void
    {
        $mailer = (string) ($event->data['mailer'] ?? '');

        foreach ((array) config("mail.mailers.{$mailer}.headers", []) as $name => $value) {
            $headers = $event->message->getHeaders();
            $headers->remove($name);
            $headers->addTextHeader($name, (string) $value);
        }
    }
}
