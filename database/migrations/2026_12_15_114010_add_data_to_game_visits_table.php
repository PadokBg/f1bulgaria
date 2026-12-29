<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * W4.18 (W4-D15): the few numbers and words a visit may carry.
     *
     * A guest's start keeps how long the game took to load (load_ms,
     * warmup_ms, chunk_ms, glb_ms, tex_ms) and, filled in 60 s later, the
     * first minute's programs, longest frame and quality steps; a clip keeps
     * its outcome (shared, downloaded, failed). Rounded numbers and fixed
     * words only, never a URL or a user agent: GameVisit::dataKeys() and
     * StoreGameVisitRequest decide what may land here.
     *
     * Nullable: rows before this migration, and every other kind, have none.
     * It ships with the release deploy.
     */
    public function up(): void
    {
        Schema::table('game_visits', function (Blueprint $table) {
            $table->json('data')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('game_visits', function (Blueprint $table) {
            $table->dropColumn('data');
        });
    }
};
