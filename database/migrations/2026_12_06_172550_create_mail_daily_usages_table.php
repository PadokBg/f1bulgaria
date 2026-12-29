<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Run the migrations.
     */
    public function up(): void
    {
        Schema::create('mail_daily_usages', function (Blueprint $table) {
            $table->id();
            // Денят е по UTC, защото така брои Resend: дневният лимит се нулира в 00:00 UTC.
            $table->date('day')->unique();
            $table->unsignedInteger('sent')->default(0);
            // Доставчикът е отказал заради лимита: денят е свършил, каквото и да показва `sent`.
            $table->timestamp('exhausted_at')->nullable();
            $table->timestamps();
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('mail_daily_usages');
    }
};
