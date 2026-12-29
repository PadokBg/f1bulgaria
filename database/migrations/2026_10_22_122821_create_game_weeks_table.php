<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * A weekly challenge that has no calendar race behind it: today only the
     * off-season rotation (WeekTrackResolver). Race weeks stay keyed by their
     * Race, so the channel posts already queued keep their (kind, subject).
     *
     * The row exists because ChannelQueue dedupes on a Model subject: one
     * row per week means one challenge post and one results post per week.
     * It also freezes the week's track once announced, so a later change to
     * the rotation order can never move a week that is already running.
     *
     * `iso_week` is the ISO week of the week's first day („2026-W50"); the
     * window is [starts_at, ends_at) in UTC.
     */
    public function up(): void
    {
        Schema::create('game_weeks', function (Blueprint $table) {
            $table->id();
            $table->string('iso_week', 8)->unique();
            $table->string('kind', 16);
            $table->string('track_slug', 64);
            $table->dateTime('starts_at');
            $table->dateTime('ends_at');
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('game_weeks');
    }
};
