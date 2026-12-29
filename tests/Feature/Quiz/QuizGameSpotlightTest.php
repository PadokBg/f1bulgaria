<?php

declare(strict_types=1);

use App\Mail\QuizWeeklyMail;
use App\Models\NewsletterSubscriber;
use App\Models\QuizQuestion;
use App\Models\User;
use App\Services\Telegram\TelegramClient;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Mail;

/**
 * The game is pinned as „Знаеш ли, че…" for the ISO weeks in
 * config('quiz.game_spotlight_weeks') — set on the server after the deploy;
 * these tests pin 40–41 of 2026 (Mondays 28.09 and 05.10) — without touching
 * the rotation of every other week.
 * Rotation expectations assume the phpunit.xml flags: live timing on, so
 * eight rotating spotlights.
 */
beforeEach(function () {
    Mail::fake();
    config([
        'features.quiz' => true,
        'features.game' => true,
        'game.promo.desktop_hint' => true,
        // Fixed pins for these tests (the shipped fallback is empty), set
        // explicitly so a local .env override cannot move them.
        'quiz.game_spotlight_weeks' => '2026-W40,2026-W41',
    ]);

    $this->mock(TelegramClient::class, function ($m) {
        $m->shouldReceive('hasCredentials')->andReturn(false);
    });

    QuizQuestion::factory()->count(5)->create();
    $this->member = User::factory()->create();
});

function mondayQuizAt(string $sofiaTime): void
{
    test()->travelTo(Carbon::parse($sofiaTime, 'Europe/Sofia'));
}

it('pins the game on the Mondays of ISO weeks 40 and 41', function (string $monday, string $campaign) {
    mondayQuizAt($monday);
    NewsletterSubscriber::create(['email' => 'abonat@example.bg', 'unsubscribe_token' => str_repeat('g', 48)]);

    $this->artisan('padok:quiz-monday')->assertSuccessful();

    Mail::assertSent(QuizWeeklyMail::class, 2);
    Mail::assertSent(QuizWeeklyMail::class, function (QuizWeeklyMail $mail) use ($campaign) {
        $html = $mail->render();

        return $mail->spotlight['title'] === 'Играта'
            && str_ends_with($mail->spotlight['url'], '/game?utm_source=quiz&utm_medium=email&utm_campaign='.$campaign)
            && str_contains($mail->spotlight['text'], 'Най-добре на компютър.')
            && str_contains($html, 'Знаеш ли, че')
            && str_contains($html, 'Изкарай една обиколка →')
            && str_contains($html, 'utm_source=quiz')
            && ! str_contains($html, 'Виж го тук');
    });
})->with([
    'week 40' => ['2026-09-28 09:00', '2026-w40'],
    'week 41' => ['2026-10-05 09:00', '2026-w41'],
]);

it('follows the pinned weeks set in config, forgiving case and spaces', function (string|array $weeks) {
    config(['quiz.game_spotlight_weeks' => $weeks]);

    mondayQuizAt('2026-10-12 09:00');
    $this->artisan('padok:quiz-monday')->assertSuccessful();

    Mail::assertSent(QuizWeeklyMail::class, fn (QuizWeeklyMail $mail) => $mail->spotlight['title'] === 'Играта'
        && str_contains($mail->spotlight['url'], 'utm_campaign=2026-w42'));
})->with([
    'env string' => ' 2026-w42 , 2026-W43,not-a-week',
    'array' => [['2026-W42', '2026-W43']],
]);

it('drops the default weeks once the pins are moved, and pins nothing when the list is empty', function (string $weeks, string $monday, string $expected) {
    config(['quiz.game_spotlight_weeks' => $weeks]);

    mondayQuizAt($monday);
    $this->artisan('padok:quiz-monday')->assertSuccessful();

    Mail::assertSent(QuizWeeklyMail::class, fn (QuizWeeklyMail $mail) => $mail->spotlight['title'] === $expected);
})->with([
    // Week 40 back on the rotation: $week % 8 = 0.
    'moved to 42–43' => ['2026-W42,2026-W43', '2026-09-28 09:00', 'Търсачката'],
    'empty' => ['', '2026-10-05 09:00', 'Календарът в телефона ти'],
]);

it('leaves the rotation of every other week exactly where it was', function (string $monday, string $expected) {
    mondayQuizAt($monday);

    $this->artisan('padok:quiz-monday')->assertSuccessful();

    Mail::assertSent(QuizWeeklyMail::class, fn (QuizWeeklyMail $mail) => $mail->spotlight['title'] === $expected
        && ! isset($mail->spotlight['cta'])
        && str_contains($mail->render(), 'Виж го тук'));
})->with([
    // $week % 8 over the unchanged SPOTLIGHTS list.
    'week 39' => ['2026-09-21 09:00', 'Таймингът на живо'],
    'week 42' => ['2026-10-12 09:00', 'Разбивката на прогнозата'],
    // The pin is for 2026 only: week 40 of 2027 rotates as usual.
    'week 40 of 2027' => ['2027-10-04 09:00', 'Търсачката'],
]);

it('falls back to the rotation when the game is switched off', function () {
    config(['features.game' => false]);
    mondayQuizAt('2026-09-28 09:00');

    $this->artisan('padok:quiz-monday')->assertSuccessful();

    Mail::assertSent(QuizWeeklyMail::class, fn (QuizWeeklyMail $mail) => $mail->spotlight['title'] === 'Търсачката');
});

it('drops the desktop hint once the phone fix is verified', function () {
    config(['game.promo.desktop_hint' => false]);
    mondayQuizAt('2026-09-28 09:00');

    $this->artisan('padok:quiz-monday')->assertSuccessful();

    Mail::assertSent(QuizWeeklyMail::class, fn (QuizWeeklyMail $mail) => $mail->spotlight['title'] === 'Играта'
        && ! str_contains($mail->render(), 'компютър'));
});

it('does not mail a member who stopped the mails, even in a pinned week', function () {
    mondayQuizAt('2026-09-28 09:00');
    $optedOut = User::factory()->create(['email_opt_out_at' => now()->subDay()]);

    $this->artisan('padok:quiz-monday')->assertSuccessful();

    Mail::assertSent(QuizWeeklyMail::class, 1);
    Mail::assertSent(QuizWeeklyMail::class, fn (QuizWeeklyMail $mail) => $mail->hasTo($this->member->email));
    Mail::assertNotSent(QuizWeeklyMail::class, fn (QuizWeeklyMail $mail) => $mail->hasTo($optedOut->email));
});

it('names the pinned spotlight in the dry run', function () {
    mondayQuizAt('2026-10-05 09:00');

    $this->artisan('padok:quiz-monday', ['--dry-run' => true])
        ->expectsOutputToContain('„Играта“')
        ->assertSuccessful();

    Mail::assertNothingSent();
});
