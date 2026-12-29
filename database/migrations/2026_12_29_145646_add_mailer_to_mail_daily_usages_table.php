<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Лимитът е на доставчика, а те вече са два (MailQuota): броим за всеки поотделно.
     */
    public function up(): void
    {
        Schema::table('mail_daily_usages', function (Blueprint $table) {
            // Досега всичко е минавало през Resend, затова старите редове са негови.
            $table->string('mailer', 40)->default('resend')->after('day');
            $table->unique(['day', 'mailer']);
            $table->dropUnique(['day']);
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        // Старият вид пази по един ред на ден: остава този на Resend.
        DB::table('mail_daily_usages')->where('mailer', '!=', 'resend')->delete();

        Schema::table('mail_daily_usages', function (Blueprint $table) {
            $table->unique('day');
            $table->dropUnique(['day', 'mailer']);
            $table->dropColumn('mailer');
        });
    }
};
