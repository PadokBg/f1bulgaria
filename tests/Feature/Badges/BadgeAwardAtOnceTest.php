<?php

declare(strict_types=1);

use App\Models\GameLapRecord;
use App\Models\User;
use App\Services\Badges\BadgeService;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Support\Facades\DB;

it('дава и останалите значки, когато друг процес присъди първата в същия миг', function () {
    // The queue worker validates a lap while an admin (or game:review-sweep)
    // approves another lap of the same player: both see no badge, both insert.
    $user = User::factory()->create();
    $lap = GameLapRecord::factory()->create(['user_id' => $user->id, 'verify_status' => 'verified']);

    $otherProcessWasHere = false;
    DB::listen(function (QueryExecuted $query) use (&$otherProcessWasHere, $user): void {
        if ($otherProcessWasHere || ! str_contains($query->sql, 'exists') || ! str_contains($query->sql, 'badge_user')) {
            return;
        }

        $otherProcessWasHere = true;
        DB::table('badge_user')->insert([
            'user_id' => $user->id,
            'badge_id' => DB::table('badges')->where('slug', 'game-first-lap')->value('id'),
            'awarded_at' => now(),
        ]);
    });

    $awarded = app(BadgeService::class)->evaluateForGameLap($lap);
    $slugs = $user->badges()->pluck('slug');

    expect($otherProcessWasHere)->toBeTrue()
        ->and($slugs->filter(fn (string $slug): bool => $slug === 'game-first-lap'))->toHaveCount(1)
        ->and($slugs)->toContain('game-track-record')
        ->and($awarded)->toBe($slugs->count() - 1);
});
