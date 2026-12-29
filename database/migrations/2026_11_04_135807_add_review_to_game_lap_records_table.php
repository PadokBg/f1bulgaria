<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * The anti-cheat review of solo laps (W3.8, owner answer D7-5).
     *
     *   steer_class:   digital — every steer byte of the trace is on the 1/8
     *                            ladder (keys, phone buttons)
     *                  analog  — anything else (gamepad, tilt, a script)
     *                  null    — the replay could not classify it
     *   review_reason: fast_bot  — beat the official ghost's fastBotMs by
     *                              more than config('game.review.fast_bot_margin_ms')
     *                  p1_margin — P1 by more than config('game.review.p1_margin_ms')
     *                  Stays after the decision, so an approved or rejected
     *                  lap still says it went through review.
     *   flagged_at:    when the server put the lap into review. The 48 h
     *                  auto-approval counts from here, not from created_at:
     *                  a lap the queue worker validated days late (it was
     *                  dead for 13 days once) still gets its full window.
     *   reviewed_at:   when the review closed (Йордан's „Одобри“ or
     *                  „Отхвърли“, or game:review-sweep); null while waiting.
     *
     * verify_status gains the value 'review': it counts on the boards like
     * 'pending' does (GameLapRecord::counted() only drops 'rejected').
     */
    public function up(): void
    {
        Schema::table('game_lap_records', function (Blueprint $table): void {
            $table->string('steer_class', 8)->nullable()->after('lap_ticks');
            $table->string('review_reason', 16)->nullable()->after('steer_class');
            $table->timestamp('flagged_at')->nullable()->after('review_reason');
            $table->timestamp('reviewed_at')->nullable()->after('flagged_at');
        });
    }

    public function down(): void
    {
        Schema::table('game_lap_records', function (Blueprint $table): void {
            $table->dropColumn(['steer_class', 'review_reason', 'flagged_at', 'reviewed_at']);
        });
    }
};
