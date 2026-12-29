<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Laps and races an admin drives while the game is locked for everybody
     * else (App\Services\Game\GameAccess). They are saved and replayed like
     * any other, but stop counting the moment the game opens, so nobody
     * starts behind times nobody else could have driven.
     */
    public function up(): void
    {
        Schema::table('game_lap_records', function (Blueprint $table): void {
            $table->boolean('driven_locked')->default(false)->after('reviewed_at');
        });

        Schema::table('game_race_records', function (Blueprint $table): void {
            $table->boolean('driven_locked')->default(false)->after('steer_class');
        });
    }

    public function down(): void
    {
        Schema::table('game_lap_records', function (Blueprint $table): void {
            $table->dropColumn('driven_locked');
        });

        Schema::table('game_race_records', function (Blueprint $table): void {
            $table->dropColumn('driven_locked');
        });
    }
};
