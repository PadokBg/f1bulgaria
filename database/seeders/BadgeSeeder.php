<?php

declare(strict_types=1);

namespace Database\Seeders;

use App\Services\Badges\BadgeService;
use Illuminate\Database\Seeder;

class BadgeSeeder extends Seeder
{
    /**
     * The sync_badge_definitions migration already does this on every fresh
     * database; the seeder stays for `db:seed` on an older dump.
     */
    public function run(BadgeService $badges): void
    {
        $badges->syncDefinitions();
    }
}
