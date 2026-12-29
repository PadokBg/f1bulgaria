<?php

declare(strict_types=1);

use App\Models\Badge;
use App\Models\User;
use App\Services\Badges\BadgeService;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\Log;

/*
 * Every badge in code must exist as a row, because award() can only attach
 * a row. Production had 5 of 12 for seven weeks: deploys run migrations but
 * never seeders, and the tests seeded BadgeSeeder, so CI never saw the gap.
 * Nothing here seeds: RefreshDatabase runs the migrations, like a deploy.
 */

/** The sync_badge_definitions migration, loaded the way the migrator loads it. */
function syncBadgeDefinitionsMigration(): Migration
{
    $files = glob(database_path('migrations/*_sync_badge_definitions.php')) ?: [];

    expect($files)->toHaveCount(1);

    return require $files[0];
}

it('има ред за всяка дефиниция само от миграциите, без сийдър', function () {
    $rows = Badge::query()->get()->keyBy('slug');

    foreach (BadgeService::DEFINITIONS as $slug => $definition) {
        expect($rows->has($slug))->toBeTrue("Missing badge row: {$slug}")
            ->and($rows[$slug]->name)->toBe($definition['name'])
            ->and($rows[$slug]->description)->toBe($definition['description'])
            ->and($rows[$slug]->icon)->toBe($definition['icon']);
    }
});

it('миграцията досъздава липсващите редове, без да пипа присъдените значки', function () {
    // Production on 18.10.2026: only the five badges seeded at launch.
    Badge::query()
        ->whereNotIn('slug', ['first-prediction', 'perfect-podium', 'high-scorer', 'pole-master', 'season-champion'])
        ->delete();

    $holder = User::factory()->create();
    $debut = Badge::query()->where('slug', 'first-prediction')->firstOrFail();
    $holder->badges()->attach($debut->id, ['awarded_at' => now()->subMonth()]);

    syncBadgeDefinitionsMigration()->up();

    expect(Badge::query()->count())->toBe(count(BadgeService::DEFINITIONS))
        ->and(Badge::query()->where('slug', 'first-prediction')->value('id'))->toBe($debut->id)
        ->and($holder->fresh()->badges()->pluck('slug')->all())->toBe(['first-prediction']);
});

it('синхронът е идемпотентен и брои само новите редове', function () {
    $service = app(BadgeService::class);

    expect($service->syncDefinitions())->toBe(0);

    Badge::query()->where('slug', 'streak-3')->delete();

    expect($service->syncDefinitions())->toBe(1)
        ->and($service->syncDefinitions())->toBe(0)
        ->and(Badge::query()->count())->toBe(count(BadgeService::DEFINITIONS));
});

it('синхронът връща името от кода и не трие чужди значки', function () {
    Badge::query()->where('slug', 'game-all-tracks')->update(['name' => 'Старо име']);
    $custom = Badge::factory()->create(['slug' => 'admin-made', 'name' => 'Ръчна']);

    app(BadgeService::class)->syncDefinitions();

    expect(Badge::query()->where('slug', 'game-all-tracks')->value('name'))
        ->toBe(BadgeService::DEFINITIONS['game-all-tracks']['name'])
        ->and($custom->fresh())->not->toBeNull();
});

it('предупреждава в лога, когато дефиницията липсва в базата', function () {
    Log::spy();
    Badge::query()->where('slug', 'first-prediction')->delete();
    $user = User::factory()->create();

    expect(app(BadgeService::class)->awardDebut($user))->toBe(0);

    Log::shouldHaveReceived('warning')->once()->withArgs(
        fn (string $message, array $context): bool => str_contains($message, 'Badge award skipped')
            && $context['slug'] === 'first-prediction'
            && $context['user_id'] === $user->id,
    );
});

it('не логва нищо при обикновено повторно присъждане', function () {
    Log::spy();
    $user = User::factory()->create();
    $service = app(BadgeService::class);

    expect($service->awardDebut($user))->toBe(1)
        ->and($service->awardDebut($user))->toBe(0);

    Log::shouldNotHaveReceived('warning');
});
