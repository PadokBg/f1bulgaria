<?php

declare(strict_types=1);

use App\Services\Badges\BadgeService;
use Illuminate\Database\Migrations\Migration;

/**
 * Puts every BadgeService::DEFINITIONS row into the badges table.
 *
 * Production had 5 of the 12 definitions: they were seeded once on 31.08,
 * and deploy.sh runs `migrate` but never seeders. award() found no row for
 * „Постоянство" or any of the six game badges and quietly awarded nothing.
 * A migration is the one step every deploy already runs, so this fixes prod
 * with no manual command.
 *
 * It calls the service on purpose, so the rows match exactly what the code
 * awards. The definitions are a class constant, not config(), so the
 * migration does not depend on config or its cache.
 *
 * Awarding what was missed is a separate, idempotent command, run after the
 * deploy: `sudo -u www-data php artisan padok:backfill-badges`.
 */
return new class extends Migration
{
    public function up(): void
    {
        app(BadgeService::class)->syncDefinitions();
    }

    /**
     * Nothing to undo. Deleting badge rows would cascade into badge_user and
     * take away badges people already hold.
     */
    public function down(): void
    {
        //
    }
};
