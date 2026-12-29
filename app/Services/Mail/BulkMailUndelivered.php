<?php

declare(strict_types=1);

namespace App\Services\Mail;

use RuntimeException;
use Throwable;

/**
 * Нито една поща не прие масовото писмо, а поне една го отказа с грешка (не заради лимита).
 */
final class BulkMailUndelivered extends RuntimeException
{
    /**
     * @param  string  $reason  съобщението на доставчика без ключа за вход: отива в лога и в базата
     * @param  bool  $worthRetrying  друга поща изобщо не е опитвана (без място или спряна): утре писмото може да мине
     */
    public function __construct(string $reason, Throwable $cause, public readonly bool $worthRetrying)
    {
        parent::__construct($reason, 0, $cause);
    }
}
