<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * One row per game failure the browser reports (the failure beacon), for
     * guests too and for failures before "Карай", which game_sessions cannot
     * see. The visitor is the same daily hash as in game_visits: it counts
     * people within a day, cannot be reversed and does not link days.
     *
     * Every stored value is an enum, a bounded integer or a short code; no
     * user agent, GPU string or browser version ever reaches this table.
     * No column may be named `token` (config/ops.php hides that name from
     * the ops query tool).
     */
    public function up(): void
    {
        Schema::create('game_failures', function (Blueprint $table) {
            $table->id();
            $table->string('visitor_key', 64);
            $table->foreignId('user_id')->nullable()->constrained()->nullOnDelete();
            $table->foreignId('game_session_id')->nullable()->constrained()->nullOnDelete();
            $table->string('stage', 16);
            $table->string('reason', 32);
            $table->string('recovery', 16);
            $table->string('device', 16);
            $table->string('mode', 16)->nullable();
            $table->string('track_slug', 64)->nullable();
            $table->string('detail', 64)->nullable();
            $table->unsignedTinyInteger('attempt')->default(1);
            $table->unsignedInteger('elapsed_ms')->nullable();
            $table->json('context');
            $table->timestamp('created_at');
            $table->index(['created_at', 'reason']);
            $table->index(['visitor_key', 'created_at']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('game_failures');
    }
};
