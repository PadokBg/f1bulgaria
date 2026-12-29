<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Two facts the register form records about itself.
     *
     * `signup_source`: the label of the link that brought the person to the
     * form (`?src=game`, `?utm_source=facebook`), carried as a hidden field —
     * no cookie. `age_confirmed_at`: when they ticked „Имам навършени 16
     * години", the terms' age limit. Google sign-ups skip the form, so both
     * stay null for them (and for every account created before this).
     */
    public function up(): void
    {
        Schema::table('users', function (Blueprint $table) {
            $table->string('signup_source', 32)->nullable();
            $table->timestamp('age_confirmed_at')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('users', function (Blueprint $table) {
            $table->dropColumn(['signup_source', 'age_confirmed_at']);
        });
    }
};
