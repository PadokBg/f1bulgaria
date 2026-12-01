<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Пази избрания отговор (1..4, NULL = пропуснат) до изхода му.
 *
 * Досега редът помнеше само ДАЛИ отговорът е верен. Когато ключът на въпрос
 * се окаже грешен (LLM въпросите от септември 2026), точките не могат да се
 * преизчислят — кой какво е избрал е изгубено. С избора в базата поправката
 * на ключа може да преоцени отговорите честно. Старите редове остават NULL:
 * тяхното е невъзстановимо.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('quiz_question_user', function (Blueprint $table) {
            $table->unsignedTinyInteger('chosen_option')->nullable()->after('quiz_question_id');
        });
    }

    public function down(): void
    {
        Schema::table('quiz_question_user', function (Blueprint $table) {
            $table->dropColumn('chosen_option');
        });
    }
};
