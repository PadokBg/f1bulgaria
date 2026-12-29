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
        Schema::create('deferred_mails', function (Blueprint $table) {
            $table->id();
            $table->string('campaign', 120);
            // Потребител (с акаунт) ИЛИ гол адрес (абонат без акаунт, админ).
            $table->foreignId('user_id')->nullable()->constrained()->cascadeOnDelete();
            $table->string('email')->nullable();
            // Сериализираният Mailable в base64; изчиства се, щом писмото тръгне или отпадне.
            $table->longText('payload')->nullable();
            $table->timestamp('not_before');
            $table->timestamp('expires_at')->nullable();
            $table->unsignedTinyInteger('attempts')->default(0);
            $table->text('last_error')->nullable();
            $table->timestamp('sent_at')->nullable();
            $table->timestamp('dropped_at')->nullable();
            $table->string('drop_reason', 40)->nullable();
            $table->timestamps();

            $table->index(['sent_at', 'dropped_at', 'not_before']);
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('deferred_mails');
    }
};
