<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * The lap board out of the index alone. Every opening of a track and every
     * saved lap reads the best lap of each player, the best sectors and the
     * number of players; without this each of them reads every lap of the
     * track row by row (10,000 laps on the week track: 0.45 s an opening).
     */
    public function up(): void
    {
        Schema::table('game_lap_records', function (Blueprint $table): void {
            $table->index(
                ['sim_version', 'track_slug', 'driven_locked', 'user_id', 'lap_ms', 'verify_status', 'sector1_ms', 'sector2_ms', 'sector3_ms'],
                'game_laps_board_index',
            );
        });
    }

    public function down(): void
    {
        Schema::table('game_lap_records', function (Blueprint $table): void {
            $table->dropIndex('game_laps_board_index');
        });
    }
};
