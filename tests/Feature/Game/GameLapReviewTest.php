<?php

declare(strict_types=1);

use App\Filament\Resources\GameLapReviews\GameLapReviewResource;
use App\Filament\Resources\GameLapReviews\Pages\ListGameLapReviews;
use App\Mail\DailyActivityMail;
use App\Models\GameLapRecord;
use App\Models\User;
use App\Services\Badges\BadgeService;
use App\Services\Game\GameLapReviewService;
use Carbon\CarbonImmutable;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Livewire\Livewire;

/*
 * The anti-cheat review of solo laps (W3.8, owner answer D7-5: a flag, a line
 * in the daily report, auto-approval after 48 h unless rejected). A flagged
 * lap counts on the boards at once; „Одобри“ gives it its badges, „Отхвърли“
 * takes it off every board, and game:review-sweep approves whatever is left
 * 48 h after the flag. The flagging itself is in ValidateGameLapJobTest, the
 * Monday wrap's wait in GameWeeklyChannelTest.
 */

beforeEach(function () {
    config(['features.game' => true, 'app.admin_access_key' => '']);
    Queue::fake();
});

function reviewAdmin(): User
{
    return User::factory()->create(['is_admin' => true]);
}

it('показва обиколките за преглед с причина, управление и кога се одобряват сами', function () {
    $this->travelTo(CarbonImmutable::parse('2026-11-04 12:00:00', 'UTC'));
    $this->actingAs(reviewAdmin());

    $waiting = GameLapRecord::factory()->for(User::factory()->create(['name' => 'Бот Ботев']))->inReview('fast_bot', 5)->create([
        'track_slug' => 'baku',
        'lap_ms' => 140000,
        'steer_class' => 'analog',
    ]);
    $approved = GameLapRecord::factory()->create([
        'verify_status' => 'verified',
        'review_reason' => 'p1_margin',
        'flagged_at' => now()->subDays(5),
        'reviewed_at' => now()->subDays(3),
    ]);
    // Never flagged: not a review, so not listed even under „Одобрена“.
    $plain = GameLapRecord::factory()->verified()->create();

    Livewire::test(ListGameLapReviews::class)
        ->assertOk()
        ->assertCanSeeTableRecords([$waiting])
        ->assertCanNotSeeTableRecords([$approved, $plain])
        ->assertSee('Бот Ботев')
        ->assertSee('Баку')
        ->assertSee('2:20.000')
        ->assertSee('По-бърза от най-бързия бот')
        ->assertSee('Аналогово (геймпад, наклон)')
        ->assertSee('Чака преглед')
        // Flagged 07:00 UTC = 09:00 Sofia on 04.11; 48 h later in Sofia time.
        ->assertSee('04.11.2026 09:00')
        ->assertSee('06.11.2026 09:00')
        ->filterTable('verify_status', 'verified')
        ->assertCanSeeTableRecords([$approved])
        ->assertCanNotSeeTableRecords([$waiting, $plain]);

    expect(GameLapReviewResource::getNavigationBadge())->toBe('1')
        ->and(GameLapReviewResource::canCreate())->toBeFalse()
        ->and(GameLapReviewResource::canEdit($waiting))->toBeFalse()
        ->and(GameLapReviewResource::canDelete($waiting))->toBeFalse()
        ->and(GameLapReviewResource::canDeleteAny())->toBeFalse();
});

it('не показва брояч в менюто, когато нищо не чака', function () {
    $this->actingAs(reviewAdmin());
    GameLapRecord::factory()->create(['verify_status' => 'verified', 'review_reason' => 'fast_bot', 'flagged_at' => now()->subDays(3)]);

    expect(GameLapReviewResource::getNavigationBadge())->toBeNull();
});

it('„Одобри“ потвърждава обиколката веднага и дава значките ѝ', function () {
    $this->actingAs(reviewAdmin());
    $player = User::factory()->create();
    $lap = GameLapRecord::factory()->for($player)->inReview('p1_margin')->create(['track_slug' => 'monza', 'lap_ms' => 95000]);

    expect($player->badges()->count())->toBe(0);

    Livewire::test(ListGameLapReviews::class)
        ->callTableAction('approve', $lap)
        ->assertNotified('Обиколката е одобрена.');

    $lap->refresh();

    expect($lap->verify_status)->toBe('verified')
        ->and($lap->reviewed_at)->not->toBeNull()
        // The reason stays: an approved lap still says it went through review.
        ->and($lap->review_reason)->toBe('p1_margin')
        ->and($player->badges()->pluck('slug')->all())->toContain('game-first-lap', 'game-track-record');

    Livewire::test(ListGameLapReviews::class)
        ->filterTable('verify_status', 'verified')
        ->assertTableActionHidden('approve', $lap)
        ->assertTableActionHidden('reject', $lap);
});

it('„Отхвърли“ маха обиколката от класациите, без дух и без значки', function () {
    $this->actingAs(reviewAdmin());
    $player = User::factory()->create(['name' => 'Бот Ботев']);
    $lap = GameLapRecord::factory()->for($player)->inReview()->create([
        'track_slug' => 'monza',
        'lap_ms' => 80000,
        'ghost_frames' => 'кадри',
        'lap_ticks' => 9600,
    ]);

    $this->getJson('/game/leaderboard/monza')->assertJsonPath('top.0.name', 'Бот Б.');

    Livewire::test(ListGameLapReviews::class)
        ->callTableAction('reject', $lap)
        ->assertNotified('Обиколката е отхвърлена.');

    $lap->refresh();

    expect($lap->verify_status)->toBe('rejected')
        ->and($lap->reviewed_at)->not->toBeNull()
        ->and($lap->ghost_frames)->toBeNull()
        ->and(GameLapRecord::query()->counted()->whereKey($lap->id)->exists())->toBeFalse()
        ->and($player->badges()->count())->toBe(0);

    $this->getJson('/game/leaderboard/monza')->assertJsonCount(0, 'top');
    $this->getJson("/game/ghost/monza/{$player->id}")->assertNotFound();
});

it('„Отхвърли“ дава рекорда на пистата на честните обиколки, които прегледът е държал зад себе си', function () {
    $this->actingAs(reviewAdmin());
    $bot = GameLapRecord::factory()->inReview('p1_margin')->create(['track_slug' => 'monza', 'lap_ms' => 90000]);

    // Verified while the lap in review held the record, so neither got the
    // badge then. A tie holds the record together.
    $first = User::factory()->create();
    $second = User::factory()->create();
    foreach ([$first, $second] as $honest) {
        $lap = GameLapRecord::factory()->for($honest)->verified()->create(['track_slug' => 'monza', 'lap_ms' => 95000]);
        app(BadgeService::class)->evaluateForGameLap($lap);
    }
    $slower = GameLapRecord::factory()->verified()->create(['track_slug' => 'monza', 'lap_ms' => 96000]);
    GameLapRecord::factory()->verified()->create(['track_slug' => 'spa', 'lap_ms' => 80000]);

    expect($first->badges()->pluck('slug')->all())->toContain('game-first-lap')->not->toContain('game-track-record');

    Livewire::test(ListGameLapReviews::class)
        ->callTableAction('reject', $bot)
        ->assertNotified('Обиколката е отхвърлена.');

    expect($first->badges()->pluck('slug')->all())->toContain('game-track-record')
        ->and($second->badges()->pluck('slug')->all())->toContain('game-track-record')
        ->and($slower->user->badges()->pluck('slug')->all())->not->toContain('game-track-record')
        ->and($bot->user->badges()->count())->toBe(0);
});

it('след „Отхвърли“ рекордът чака, докато по-бързата обиколка не е потвърдена', function (array $holderState) {
    $bot = GameLapRecord::factory()->inReview()->create(['track_slug' => 'monza', 'lap_ms' => 90000]);
    $holder = GameLapRecord::factory()->create(['track_slug' => 'monza', 'lap_ms' => 93000, ...$holderState]);
    $honest = GameLapRecord::factory()->verified()->create(['track_slug' => 'monza', 'lap_ms' => 95000]);

    expect(app(GameLapReviewService::class)->reject($bot))->toBeTrue();

    // The holder gets its badge when it is verified (the job, „Одобри“ or the sweep).
    expect($holder->user->badges()->count())->toBe(0)
        ->and($honest->user->badges()->count())->toBe(0);
})->with([
    'pending' => [['verify_status' => 'pending']],
    // A closure: now() needs the app, which is not there when Pest reads the datasets.
    'another lap in review' => [fn (): array => ['verify_status' => 'review', 'review_reason' => 'fast_bot', 'flagged_at' => now()]],
]);

it('обиколка, която не успяхме да преиграем, не държи рекорда', function () {
    $bot = GameLapRecord::factory()->inReview()->create(['track_slug' => 'monza', 'lap_ms' => 90000]);
    $unverified = GameLapRecord::factory()->create(['track_slug' => 'monza', 'lap_ms' => 63000, 'verify_status' => 'error']);
    $honest = GameLapRecord::factory()->verified()->create(['track_slug' => 'monza', 'lap_ms' => 95000]);

    app(GameLapReviewService::class)->reject($bot);

    expect($honest->user->badges()->pluck('slug')->all())->toBe(['game-track-record'])
        ->and($unverified->user->badges()->count())->toBe(0);
});

it('решава само веднъж, когато кликът и автоматичното одобрение съвпаднат', function () {
    $reviews = app(GameLapReviewService::class);
    $lap = GameLapRecord::factory()->inReview()->create();

    expect($reviews->approve($lap))->toBeTrue()
        ->and($reviews->approve($lap))->toBeFalse()
        ->and($reviews->reject($lap))->toBeFalse()
        ->and($lap->refresh()->verify_status)->toBe('verified');

    // A decided lap leaves the Filament action with nothing to do.
    $rejected = GameLapRecord::factory()->inReview()->create();
    $reviews->reject($rejected);

    expect($reviews->approve($rejected))->toBeFalse()
        ->and($rejected->refresh()->verify_status)->toBe('rejected');
});

it('пуска до прегледа само админи', function () {
    $this->actingAs(User::factory()->create(['is_admin' => false]));

    expect(GameLapReviewResource::canViewAny())->toBeFalse();
    $this->get(GameLapReviewResource::getUrl('index'))->assertForbidden();
});

it('game:review-sweep одобрява 48 ч след маркирането, дава значките и е идемпотентна', function () {
    $this->travelTo(CarbonImmutable::parse('2026-11-04 12:00:00', 'UTC'));
    $player = User::factory()->create();
    $lap = GameLapRecord::factory()->for($player)->inReview('fast_bot', 0)->create(['track_slug' => 'monza', 'lap_ms' => 95000]);
    // Driven ten days ago, validated (and flagged) only now: the worker was
    // down. It still gets its full 48 h from the flag.
    $late = GameLapRecord::factory()->inReview('fast_bot', 0)->create(['created_at' => now()->subDays(10)]);

    $this->travelTo(now()->addHours(47)->addMinutes(59));
    $this->artisan('game:review-sweep')->expectsOutput('Няма обиколки с изтекъл срок за преглед.')->assertSuccessful();

    expect($lap->refresh()->verify_status)->toBe('review')
        ->and($player->badges()->count())->toBe(0);

    $this->travelTo(now()->addMinute());
    $this->artisan('game:review-sweep', ['--dry-run' => true])->assertSuccessful();

    expect($lap->refresh()->verify_status)->toBe('review');

    $this->artisan('game:review-sweep')->expectsOutputToContain('Одобрени автоматично: 2.')->assertSuccessful();

    expect($lap->refresh()->verify_status)->toBe('verified')
        ->and($lap->reviewed_at?->equalTo(now()))->toBeTrue()
        ->and($late->refresh()->verify_status)->toBe('verified')
        ->and($player->badges()->pluck('slug')->all())->toContain('game-first-lap');

    $this->artisan('game:review-sweep')->expectsOutput('Няма обиколки с изтекъл срок за преглед.')->assertSuccessful();
});

it('не одобрява рано късно валидирана обиколка, а стара без маркиране — да', function () {
    $this->travelTo(CarbonImmutable::parse('2026-11-04 12:00:00', 'UTC'));
    $late = GameLapRecord::factory()->inReview('p1_margin', 1)->create(['created_at' => now()->subDays(10)]);
    // A review row with no flag time can only come from a manual edit: the
    // sweep falls back to created_at rather than keep it forever.
    $unflagged = GameLapRecord::factory()->create([
        'verify_status' => 'review',
        'review_reason' => 'fast_bot',
        'flagged_at' => null,
        'created_at' => now()->subDays(3),
    ]);

    $this->artisan('game:review-sweep')->assertSuccessful();

    expect($late->refresh()->verify_status)->toBe('review')
        ->and($unflagged->refresh()->verify_status)->toBe('verified');
});

it('е в разписанието всеки час', function () {
    $sweep = collect(app(Schedule::class)->events())
        ->filter(fn ($event): bool => str_contains((string) $event->command, 'game:review-sweep'));

    expect($sweep)->toHaveCount(1)
        ->and($sweep->first()->expression)->toBe('12 * * * *');
});

it('пише в дневния отчет колко обиколки чакат преглед и от кога', function () {
    config(['app.admin_report_email' => 'admin@padok.bg']);
    $this->travelTo(CarbonImmutable::parse('2026-11-04 21:00:00', 'UTC'));
    Mail::fake();

    GameLapRecord::factory()->create(['verify_status' => 'review', 'review_reason' => 'fast_bot', 'flagged_at' => '2026-11-03 12:20:00']);
    GameLapRecord::factory()->create(['verify_status' => 'review', 'review_reason' => 'p1_margin', 'flagged_at' => '2026-11-04 08:00:00']);
    // Decided: not waiting any more.
    GameLapRecord::factory()->create(['verify_status' => 'verified', 'review_reason' => 'fast_bot', 'flagged_at' => '2026-11-01 08:00:00']);

    $this->artisan('report:daily-activity')->assertSuccessful();

    Mail::assertSent(DailyActivityMail::class, function (DailyActivityMail $mail): bool {
        // 12:20 UTC is 14:20 in Sofia.
        expect($mail->stats['game'])->toBe('Никой не е отварял играта · 2 обиколки за преглед (най-старата от 03.11, 14:20 ч.)')
            ->and($mail->render())->toContain('2 обиколки за преглед');

        return true;
    });
});

it('пише една обиколка за преглед в единствено число', function () {
    config(['app.admin_report_email' => 'admin@padok.bg']);
    $this->travelTo(CarbonImmutable::parse('2026-11-04 21:00:00', 'UTC'));
    Mail::fake();

    GameLapRecord::factory()->create(['verify_status' => 'review', 'review_reason' => 'fast_bot', 'flagged_at' => '2026-11-04 08:05:00']);

    $this->artisan('report:daily-activity')->assertSuccessful();

    Mail::assertSent(
        DailyActivityMail::class,
        fn (DailyActivityMail $mail): bool => str_ends_with((string) $mail->stats['game'], ' · 1 обиколка за преглед (от 04.11, 10:05 ч.)'),
    );
});
