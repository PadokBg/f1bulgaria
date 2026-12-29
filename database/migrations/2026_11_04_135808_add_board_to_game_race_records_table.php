<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Race boards per level and format (W3.4, owner answer 18.10: ranking per
     * level). A board is (track, level, laps): six per track.
     *
     *   level:       novak | pilot | champion (the race trace header, race.js
     *                RACE_LEVELS); existing rows are champion, today's race
     *   laps:        1 (Спринт) or 3 (Пълно); existing rows are 3
     *   steer_class: digital | analog | null, as on game_lap_records; races
     *                are classified, never reviewed (LB-9)
     *
     * The board index replaces the versions-track-total index: every board
     * read filters the versions, the track, the level and the laps and sorts
     * by total_ms.
     */
    public function up(): void
    {
        Schema::table('game_race_records', function (Blueprint $table): void {
            $table->string('level', 8)->default('champion')->after('race_version');
            $table->unsignedTinyInteger('laps')->default(3)->after('level');
            $table->string('steer_class', 8)->nullable()->after('race_ticks');

            $table->dropIndex('game_races_versions_track_total_index');
            $table->index(
                ['sim_version', 'race_version', 'track_slug', 'level', 'laps', 'total_ms'],
                'game_races_board_total_index',
            );
        });
    }

    public function down(): void
    {
        Schema::table('game_race_records', function (Blueprint $table): void {
            $table->dropIndex('game_races_board_total_index');
            $table->index(
                ['sim_version', 'race_version', 'track_slug', 'total_ms'],
                'game_races_versions_track_total_index',
            );

            $table->dropColumn(['level', 'laps', 'steer_class']);
        });
    }
};
