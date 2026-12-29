<?php

declare(strict_types=1);

use App\Services\Badges\BadgeService;
use Illuminate\Database\Migrations\Migration;

/**
 * Renames „По-бърз от Падок“ to „По-бърз от Чичо Падок“ (W3.6, owner
 * answer D7-4: the official ghost is called „Чичо Падок“).
 *
 * BadgeService::DEFINITIONS reaches the database only through
 * syncDefinitions(), and 2026_10_19 sync_badge_definitions ran once per
 * database, so a rename needs its own migration (see the note on
 * DEFINITIONS). The slug stays game-beat-official, so every award already
 * given keeps its row and only the name and description change.
 */
return new class extends Migration
{
    public function up(): void
    {
        app(BadgeService::class)->syncDefinitions();
    }

    /**
     * Nothing to undo: an older deploy's code syncs its own names back the
     * next time syncDefinitions() runs (padok:backfill-badges), and deleting
     * rows would cascade into badge_user.
     */
    public function down(): void
    {
        //
    }
};
