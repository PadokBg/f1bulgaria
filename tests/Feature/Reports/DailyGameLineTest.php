<?php

declare(strict_types=1);

use App\Mail\DailyActivityMail;
use App\Models\GameFailure;
use App\Models\GameLapRecord;
use App\Models\GameRaceRecord;
use App\Models\GameSession;
use App\Models\GameVisit;
use App\Models\User;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\Mail;

/*
 * The game's one line in the 23:55 admin mail (growth plan §7.3): opened,
 * started, how far registered players got, where people came from, and the
 * failures the browser reported.
 */

beforeEach(function () {
    config(['app.admin_report_email' => 'admin@padok.bg', 'features.game' => true]);
    $this->travelTo(CarbonImmutable::parse('2026-09-24 12:00:00', 'Europe/Sofia'));
    Mail::fake();
});

it('събира играта в един ред: отваряния, стартове, С1, източници и грешки', function () {
    GameVisit::factory()->mobile()->create(['visitor_key' => str_repeat('a', 64), 'utm_source' => 'telegram']);
    GameVisit::factory()->create(['visitor_key' => str_repeat('b', 64), 'utm_source' => 'telegram']);
    GameVisit::factory()->create(['visitor_key' => str_repeat('c', 64), 'src' => 'home']);
    GameVisit::factory()->create(['visitor_key' => str_repeat('d', 64)]);
    GameVisit::factory()->start()->create(['visitor_key' => str_repeat('a', 64)]);
    GameSession::factory()->create(['max_speed' => 150, 'max_progress' => 0.6]);
    GameFailure::factory()->create();

    $this->artisan('report:daily-activity')->assertSuccessful();

    Mail::assertSent(DailyActivityMail::class, function (DailyActivityMail $mail): bool {
        expect($mail->stats['game'])->toBe(
            '4 отваряния (1 от телефон) · 2 старта (1 от гости) · регистрирани: 1 човек до С1, 0 с валидна обиколка'
            .' · откъде (души): telegram 2, без етикет 1, home 1 · грешки: 1'
        );

        return true;
    });
});

it('казва го кратко, когато никой не е отварял играта', function () {
    $this->artisan('report:daily-activity')->assertSuccessful();

    Mail::assertSent(DailyActivityMail::class, fn (DailyActivityMail $mail): bool => $mail->stats['game'] === 'Никой не е отварял играта.');
});

it('не споменава играта, когато е изключена', function () {
    config(['features.game' => false]);
    GameVisit::factory()->create();

    $this->artisan('report:daily-activity')->assertSuccessful();

    Mail::assertSent(DailyActivityMail::class, fn (DailyActivityMail $mail): bool => $mail->stats['game'] === null);
});

it('показва реда в самото писмо', function () {
    GameVisit::factory()->create(['utm_source' => 'digest']);

    $this->artisan('report:daily-activity')->assertSuccessful();

    Mail::assertSent(DailyActivityMail::class, function (DailyActivityMail $mail): bool {
        $html = $mail->render();

        return str_contains($html, 'Игра:') && str_contains($html, 'digest 1');
    });
});

it('не брои тестовете на админа като играч', function () {
    GameSession::factory()->for(User::factory()->create(['is_admin' => true]))
        ->create(['max_speed' => 250, 'max_progress' => 1, 'lap_count' => 1, 'valid_lap_count' => 1]);

    $this->artisan('report:daily-activity')->assertSuccessful();

    Mail::assertSent(DailyActivityMail::class, fn (DailyActivityMail $mail): bool => $mail->stats['game'] === 'Никой не е отварял играта.');
});

it('в неделя вечер напомня, че утре излизат резултатите, само ако има обиколки за преглед', function () {
    $note = 'Утре в 10:00 ч. резултатите от седмицата отиват в канала без обиколките, които още чакат в „Обиколки за преглед“.';
    $notes = function (string $sofia): array {
        Mail::fake();
        $this->travelTo(CarbonImmutable::parse($sofia, 'Europe/Sofia'));
        $this->artisan('report:daily-activity')->assertSuccessful();

        return Mail::sent(DailyActivityMail::class)->sole()->stats['game_notes'];
    };

    expect($notes('2027-01-17 23:55:00'))->toBe([]);

    GameLapRecord::factory()->create(['verify_status' => 'review', 'review_reason' => 'p1_margin', 'flagged_at' => '2027-01-17 18:00:00']);

    expect($notes('2027-01-16 23:55:00'))->toBe([])
        ->and($notes('2027-01-18 23:55:00'))->toBe([])
        ->and($notes('2027-01-17 23:55:00'))->toBe([$note])
        ->and(Mail::sent(DailyActivityMail::class)->sole()->render())->toContain($note);

    config(['features.game' => false]);

    expect($notes('2027-01-17 23:55:00'))->toBe([]);
});

it('брои каранията, които сървърът не успя да преиграе днес, и докато играта е заключена', function () {
    // Last tried yesterday: said in yesterday's mail.
    GameLapRecord::factory()->create(['verify_status' => 'error', 'updated_at' => now()->subDay()]);
    GameLapRecord::factory()->create(['verify_status' => 'verified']);
    config(['features.game' => false]);

    $this->artisan('report:daily-activity')->assertSuccessful();

    GameLapRecord::factory()->count(2)->create(['verify_status' => 'error']);
    GameRaceRecord::factory()->create(['verify_status' => 'error']);

    $this->artisan('report:daily-activity')->assertSuccessful();

    $mails = Mail::sent(DailyActivityMail::class);

    expect($mails->first()->stats['game_notes'])->toBe([])
        ->and($mails->last()->stats['game_notes'])->toBe([
            'Днес сървърът не успя да преиграе 3 карания (2 обиколки, 1 състезание). Не се броят в класацията, докато не успее; опитва пак всеки час, до две седмици.',
        ])
        ->and($mails->last()->render())->toContain('не успя да преиграе 3 карания');
});
