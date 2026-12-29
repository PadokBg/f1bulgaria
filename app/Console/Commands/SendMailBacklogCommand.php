<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Models\DeferredMail;
use App\Services\Mail\MailBacklog;
use App\Services\Mail\MailQuota;
use Illuminate\Console\Command;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * Праща масовите писма, които вчера не се събраха в дневния лимит на
 * доставчика (виж MailQuota и MailBacklog).
 *
 * Буди се всеки час, а прозорецът е тук, както при рекапа: писмата тръгват
 * само в приличен час софийско време, за да не будят хората. Започва в
 * MailQuota::RESUME_HOUR, часа, за който отлагането обещава писмото.
 */
class SendMailBacklogCommand extends Command
{
    protected $signature = 'padok:send-mail-backlog
        {--any-hour : Праща и извън прозореца 9-21 ч. (за ръчно пускане)}';

    protected $description = 'Праща отложените масови писма, докато има място в дневния лимит на доставчика.';

    private const LATEST_HOUR = 21;

    /**
     * Ръчният пуск (--any-hour) не минава през withoutOverlapping на крона.
     * Без тази ключалка два пуска едновременно пращат едни и същи писма.
     */
    private const LOCK_NAME = 'padok:send-mail-backlog';

    /** Пускът праща под 100 писма за около минута; ключалка на умрял процес изтича сама. */
    private const LOCK_SECONDS = 1800;

    public function handle(MailBacklog $backlog): int
    {
        // Празен ред: тихо, за да не пише в scheduler.log по ред на всеки час.
        if (! DeferredMail::query()->pending()->exists()) {
            return self::SUCCESS;
        }

        if (! $this->option('any-hour') && ! $this->withinWindow()) {
            $this->info('Извън прозореца ('.MailQuota::RESUME_HOUR.':00-'.self::LATEST_HOUR.':59 софийско) — изчакваме.');

            return self::SUCCESS;
        }

        $lock = Cache::lock(self::LOCK_NAME, self::LOCK_SECONDS);

        if (! $lock->get()) {
            $this->warn('Друг пуск вече праща отложените писма — този излиза.');

            return self::SUCCESS;
        }

        try {
            $outcome = $backlog->deliverDue();
        } finally {
            $lock->release();
        }

        $summary = "Отложени писма: пратени {$outcome['sent']}, отпаднали {$outcome['dropped']}, "
            ."с грешка {$outcome['failed']}, чакат още {$outcome['waiting']}.";

        $this->info($summary);

        if ($outcome['sent'] + $outcome['dropped'] + $outcome['failed'] > 0) {
            Log::info($summary);
        }

        return self::SUCCESS;
    }

    private function withinWindow(): bool
    {
        $hour = Carbon::now('Europe/Sofia')->hour;

        return $hour >= MailQuota::RESUME_HOUR && $hour <= self::LATEST_HOUR;
    }
}
