<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Where a game visit came from, without a cookie.
     *
     * The page reads `src` (an internal placement: home, race, prediction…)
     * and the `utm_*` labels (mails, Telegram, shares, ads) from its own URL
     * when it mounts and sends them with that page load's visit POSTs. Nothing
     * is stored in the browser, so the policy's "session and CSRF cookies
     * only" stays true. `landing` is the track the link named (`?track=`),
     * `in_app` the in-app browser recognised from the user agent on the
     * server (App\Support\InAppBrowser: instagram, facebook, messenger,
     * telegram, viber, tiktok, or 'none' for a regular browser).
     *
     * All nullable: rows before this migration, and visits that arrive with
     * no label, simply have none. A NULL `in_app` means "not measured".
     */
    public function up(): void
    {
        Schema::table('game_visits', function (Blueprint $table) {
            $table->string('src', 32)->nullable();
            $table->string('utm_source', 32)->nullable();
            $table->string('utm_medium', 32)->nullable();
            $table->string('utm_campaign', 64)->nullable();
            $table->string('utm_content', 32)->nullable();
            $table->string('landing', 64)->nullable();
            $table->string('in_app', 16)->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('game_visits', function (Blueprint $table) {
            $table->dropColumn(['src', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'landing', 'in_app']);
        });
    }
};
