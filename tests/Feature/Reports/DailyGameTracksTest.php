<?php

declare(strict_types=1);

use App\Mail\DailyActivityMail;
use App\Models\Race;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\Mail;

/*
 * Calendar coverage in the 23:55 admin mail: upcoming races whose circuit
 * has no game track. WeekTrackResolver skips them silently, which is how
 * Madrid and Sepang went unnoticed in 2026.
 */

beforeEach(function () {
    $this->travelTo(CarbonImmutable::parse('2026-10-19 12:00:00', 'Europe/Sofia'));

    config([
        'app.admin_report_email' => 'admin@padok.bg',
        'features.game' => true,
        // Only the keys matter: they are the Jolpica circuit ids.
        'game.tracks' => ['americas' => [], 'interlagos' => [], 'yas_marina' => []],
    ]);

    Mail::fake();
});

/** @return array<string, mixed> */
function gameTracksSection(): array
{
    test()->artisan('report:daily-activity')->assertSuccessful();

    $section = null;

    Mail::assertSent(DailyActivityMail::class, function (DailyActivityMail $mail) use (&$section): bool {
        $section = $mail->stats['health']['game_tracks'];

        return true;
    });

    return $section;
}

it('изброява предстоящите кръгове без писта в играта', function () {
    Race::factory()->create(['jolpica_id' => 'americas', 'race_datetime_utc' => now()->addDays(5)]);
    Race::factory()->create([
        'jolpica_id' => 'madring',
        'name' => 'Spanish Grand Prix',
        'race_datetime_utc' => CarbonImmutable::parse('2027-06-13 13:00:00', 'UTC'),
    ]);
    // Already raced: no longer a gap anyone can act on.
    Race::factory()->create(['jolpica_id' => 'sepang', 'race_datetime_utc' => now()->subDays(15)]);

    $section = gameTracksSection();

    expect($section['upcoming'])->toBe(2)
        ->and($section['uncovered_count'])->toBe(1)
        ->and($section['uncovered'])->toHaveCount(1)
        ->and($section['uncovered'][0])->toStartWith('madring (')
        ->and($section['uncovered'][0])->toEndWith(', 13.06.2027)')
        ->and($section['line'])->toStartWith('1 от 2 предстоящи кръга е без писта в играта и седмицата му се прескача: madring (')
        ->and($section['line'])->not->toContain('sepang')
        ->and($section['problems'])->toBe([]);
});

it('изрежда първите пет и брои останалите', function () {
    foreach (range(1, 7) as $week) {
        Race::factory()->create(['jolpica_id' => "new-circuit-{$week}", 'race_datetime_utc' => now()->addWeeks($week)]);
    }

    $section = gameTracksSection();

    expect($section['uncovered'])->toHaveCount(5)
        ->and($section['uncovered_count'])->toBe(7)
        ->and($section['line'])->toStartWith('7 от 7 предстоящи кръга са без писта в играта и седмиците им се прескачат: new-circuit-1 (')
        ->and($section['line'])->toEndWith(' и още 2.')
        ->and($section['line'])->not->toContain('new-circuit-6');
});

it('казва го с един ред, когато всеки предстоящ кръг има писта', function () {
    Race::factory()->create(['jolpica_id' => 'americas', 'race_datetime_utc' => now()->addDays(5)]);
    Race::factory()->create(['jolpica_id' => 'interlagos', 'race_datetime_utc' => now()->addDays(19)]);

    expect(gameTracksSection()['line'])->toBe('Всички 2 предстоящи кръга имат писта в играта.');
});

it('казва, когато календарът напред е празен', function () {
    Race::factory()->create(['jolpica_id' => 'yas_marina', 'race_datetime_utc' => now()->subDays(10)]);

    expect(gameTracksSection()['line'])
        ->toBe('Няма предстоящи кръгове в календара (следващият сезон още не е синхронизиран).');
});

it('не вдига аларма в темата заради празнина в календара', function () {
    // Far enough out that the league section has no lock alarm of its own.
    Race::factory()->create([
        'jolpica_id' => 'madring',
        'race_datetime_utc' => now()->addDays(30),
        'qualifying_datetime_utc' => now()->addDays(29),
    ]);

    $this->artisan('report:daily-activity')->assertSuccessful();

    Mail::assertSent(DailyActivityMail::class, fn (DailyActivityMail $mail): bool => $mail->stats['health']['problems'] === []
        && $mail->envelope()->subject === 'Падок — дневен отчет · 19.10.2026');
});

it('не проверява покритието при изключена игра', function () {
    config(['features.game' => false, 'features.game_opens_at' => null]);
    Race::factory()->create(['jolpica_id' => 'madring', 'race_datetime_utc' => now()->addDays(3)]);

    $section = gameTracksSection();

    expect($section['enabled'])->toBeFalse()
        ->and($section['uncovered'])->toBe([])
        ->and($section['line'])->toBe('Играта е изключена (FEATURE_GAME).');
});

it('says until when the game is locked, and does not call it a fault', function (string $opensAt, string $line) {
    config(['features.game' => false, 'features.game_opens_at' => $opensAt]);

    $section = gameTracksSection();

    expect($section['line'])->toBe($line)
        ->and($section['problems'])->toBe([]);
})->with([
    'ahead' => ['2027-01-11T10:30', 'Играта е заключена до 11.01, 10:30 ч.'],
    'passed and still locked' => ['2026-10-19T10:30', 'Играта още е заключена, а трябваше да отвори на 19.10, 10:30 ч. Отваря я FEATURE_GAME.'],
]);

it('показва реда в конзолния преглед', function () {
    Race::factory()->create(['jolpica_id' => 'madring', 'race_datetime_utc' => now()->addDays(30)]);

    $this->artisan('report:daily-activity --preview')
        // One table row is one write, and each expectation consumes one write.
        ->expectsOutputToContain('е без писта в играта и седмицата му се прескача: madring (')
        ->assertSuccessful();
});

it('показва реда за пистите в самото писмо', function () {
    Race::factory()->create(['jolpica_id' => 'madring', 'race_datetime_utc' => now()->addDays(30)]);

    $this->artisan('report:daily-activity')->assertSuccessful();

    Mail::assertSent(DailyActivityMail::class, function (DailyActivityMail $mail): bool {
        $html = $mail->render();

        return str_contains($html, 'Писти:') && str_contains($html, 'madring (');
    });
});
