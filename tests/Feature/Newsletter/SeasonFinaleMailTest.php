<?php

declare(strict_types=1);

use App\Mail\SeasonFinaleMail;
use App\Models\NewsletterSend;
use App\Models\NewsletterSubscriber;
use App\Models\Prediction;
use App\Models\PredictionScore;
use App\Models\Race;
use App\Models\Result;
use App\Models\Season;
use App\Models\User;
use Illuminate\Support\Facades\Mail;

/*
 * Писмото в края на сезона: благодарност до всички, играли в Лигата на
 * прогнозите, с крайното им място. Разпратено писмо не се връща, затова
 * командата отказва, докато класирането не е крайно.
 */

beforeEach(function () {
    Mail::fake();
});

function seasonFinaleRace(Season $season, int $round, bool $withRaceResults = true): Race
{
    $race = Race::factory()->create([
        'season_id' => $season->id,
        'round' => $round,
        'race_datetime_utc' => now()->subWeeks(10 - $round),
    ]);

    if ($withRaceResults) {
        Result::factory()->create(['race_id' => $race->id, 'session_type' => 'race']);
    }

    return $race;
}

/** Прогноза за кръга; без точки = още неточкувана. */
function seasonFinalePrediction(Race $race, User $user, ?int $points): Prediction
{
    $prediction = Prediction::factory()->create([
        'race_id' => $race->id,
        'user_id' => $user->id,
    ]);

    if ($points !== null) {
        PredictionScore::factory()->create([
            'prediction_id' => $prediction->id,
            'points' => $points,
            'breakdown_json' => ['p1' => $points],
        ]);
    }

    return $prediction;
}

/**
 * Свършил сезон с два точкувани кръга. Всеки играч има прогноза за първия
 * кръг с дадените точки, подредени по класирането.
 *
 * @param  array<int, int>  $pointsByPlayer
 * @return array{season: Season, players: array<int, User>}
 */
function seasonFinaleFinished(array $pointsByPlayer, int $year = 2026, bool $current = true): array
{
    $season = Season::factory()->create(['year' => $year, 'is_current' => $current]);
    $first = seasonFinaleRace($season, 1);
    seasonFinaleRace($season, 2);

    $players = [];

    foreach ($pointsByPlayer as $points) {
        $player = User::factory()->create();
        seasonFinalePrediction($first, $player, $points);
        $players[] = $player;
    }

    return ['season' => $season, 'players' => $players];
}

it('праща само на играчите от сезона, всеки със своето място', function () {
    ['players' => $players] = seasonFinaleFinished([50, 40, 30, 20]);
    $bystander = User::factory()->create();
    NewsletterSubscriber::create(['email' => 'abonat@example.bg', 'unsubscribe_token' => str_repeat('t', 48)]);

    $this->artisan('padok:season-finale')->assertSuccessful();

    Mail::assertSent(SeasonFinaleMail::class, 4);
    Mail::assertNotSent(SeasonFinaleMail::class, fn (SeasonFinaleMail $mail) => $mail->hasTo($bystander->email) || $mail->hasTo('abonat@example.bg'));
    Mail::assertSent(SeasonFinaleMail::class, fn (SeasonFinaleMail $mail) => $mail->hasTo($players[3]->email)
        && $mail->position === 4
        && $mail->participants === 4
        && $mail->points === 20
        && $mail->predictions === 1);
});

it('първите трима получават писмото с наградата, останалите благодарността', function () {
    ['players' => $players] = seasonFinaleFinished([50, 40, 30, 20]);

    $this->artisan('padok:season-finale')->assertSuccessful();

    Mail::assertSent(SeasonFinaleMail::class, function (SeasonFinaleMail $mail) use ($players) {
        if (! $mail->hasTo($players[1]->email)) {
            return false;
        }

        $html = $mail->render();

        return $mail->envelope()->subject === 'Поздравления: второ място в Лигата на прогнозите! 🏆'
            && str_contains($html, 'Ти си сред първите трима')
            && str_contains($html, 'второ място')
            && str_contains($html, 'ще ти пишем лично')
            && str_contains($html, 'Правим това за първи път');
    });

    Mail::assertSent(SeasonFinaleMail::class, function (SeasonFinaleMail $mail) use ($players) {
        if (! $mail->hasTo($players[3]->email)) {
            return false;
        }

        $html = $mail->render();

        return $mail->envelope()->subject === 'Сезон 2026 приключи. Благодарим ти за прогнозите! 🏁'
            && str_contains($html, 'ще се свържем лично с първите трима')
            && ! str_contains($html, 'Ти си сред първите трима')
            && str_contains($html, 'Правим това за първи път');
    });
});

it('прескача спрелите имейлите и банатите, но мястото остава като на сайта', function () {
    ['players' => $players] = seasonFinaleFinished([50, 40, 30]);
    $players[0]->forceFill(['email_opt_out_at' => now()])->save();
    $players[1]->forceFill(['banned_at' => now()])->save();

    $this->artisan('padok:season-finale')->assertSuccessful();

    Mail::assertSent(SeasonFinaleMail::class, 1);
    Mail::assertSent(SeasonFinaleMail::class, fn (SeasonFinaleMail $mail) => $mail->hasTo($players[2]->email)
        && $mail->position === 3
        && $mail->participants === 3);
});

it('при равни точки по-напред е повечето прогнози, както на сайта', function () {
    ['season' => $season, 'players' => $players] = seasonFinaleFinished([50, 40, 30, 30]);
    seasonFinalePrediction($season->races()->where('round', 2)->firstOrFail(), $players[3], 0);

    $this->artisan('padok:season-finale')->assertSuccessful();

    Mail::assertSent(SeasonFinaleMail::class, fn (SeasonFinaleMail $mail) => $mail->hasTo($players[3]->email) && $mail->position === 3);
    Mail::assertSent(SeasonFinaleMail::class, fn (SeasonFinaleMail $mail) => $mail->hasTo($players[2]->email) && $mail->position === 4);
});

it('отказва при пълно равенство около наградните места', function () {
    seasonFinaleFinished([50, 40, 30, 30]);

    $this->artisan('padok:season-finale')
        ->expectsOutputToContain('Равенство за място #3')
        ->assertFailed();

    Mail::assertNothingSent();
    expect(NewsletterSend::query()->count())->toBe(0);
});

it('отказва, докато сезонът не е свършил', function () {
    ['season' => $season] = seasonFinaleFinished([50, 40]);
    Race::factory()->create([
        'season_id' => $season->id,
        'round' => 3,
        'race_datetime_utc' => now()->addWeek(),
    ]);

    $this->artisan('padok:season-finale')
        ->expectsOutputToContain('още не е свършил')
        ->assertFailed();

    Mail::assertNothingSent();
    expect(NewsletterSend::query()->count())->toBe(0);
});

it('отказва, докато последният кръг няма резултати от състезанието', function () {
    ['season' => $season] = seasonFinaleFinished([50, 40]);
    $last = seasonFinaleRace($season, 3, withRaceResults: false);
    // Спринтът не стига: прогнозите са за неделното състезание.
    Result::factory()->create(['race_id' => $last->id, 'session_type' => 'sprint']);

    $this->artisan('padok:season-finale')
        ->expectsOutputToContain('Класирането още не е крайно')
        ->assertFailed();

    Mail::assertNothingSent();
    expect(NewsletterSend::query()->count())->toBe(0);
});

it('отказва, докато има неточкувани прогнози', function () {
    ['season' => $season] = seasonFinaleFinished([50, 40]);
    seasonFinalePrediction($season->races()->where('round', 2)->firstOrFail(), User::factory()->create(), null);

    $this->artisan('padok:season-finale')
        ->expectsOutputToContain('Неточкувани прогнози: 1')
        ->assertFailed();

    Mail::assertNothingSent();
    expect(NewsletterSend::query()->count())->toBe(0);
});

it('не праща втори път при повторен пуск, а --force праща нарочно', function () {
    seasonFinaleFinished([50]);

    $this->artisan('padok:season-finale')->assertSuccessful();
    $this->artisan('padok:season-finale')
        ->expectsOutputToContain('вече е изпращано')
        ->assertSuccessful();

    Mail::assertSent(SeasonFinaleMail::class, 1);
    expect(NewsletterSend::query()->where('mail_type', 'season-finale-2026')->count())->toBe(1);

    $this->artisan('padok:season-finale', ['--force' => true])->assertSuccessful();

    Mail::assertSent(SeasonFinaleMail::class, 2);
});

it('dry-run показва кой какво би получил, без да праща и маркира', function () {
    ['players' => $players] = seasonFinaleFinished([50, 40, 30, 20]);
    $players[3]->forceFill(['email_opt_out_at' => now()])->save();

    $this->artisan('padok:season-finale', ['--dry-run' => true])
        ->expectsTable(['Място', 'Играч', 'Точки', 'Прогнози', 'Писмо'], [
            [1, $players[0]->name, 50, 1, 'награда'],
            [2, $players[1]->name, 40, 1, 'награда'],
            [3, $players[2]->name, 30, 1, 'награда'],
        ])
        ->expectsOutputToContain('Биха получили писмо: 3 от 4 играчи (1 са спрели имейлите или са банати)')
        ->assertSuccessful();

    Mail::assertNothingSent();
    expect(NewsletterSend::query()->count())->toBe(0);
});

it('--season праща за посочения сезон, а не за текущия', function () {
    ['players' => $players] = seasonFinaleFinished([50], year: 2025, current: false);
    // Текущият сезон тепърва започва: без --season командата би отказала.
    $current = Season::factory()->create(['year' => 2026, 'is_current' => true]);
    Race::factory()->create(['season_id' => $current->id, 'round' => 1, 'race_datetime_utc' => now()->addMonths(3)]);

    $this->artisan('padok:season-finale')->assertFailed();
    $this->artisan('padok:season-finale', ['--season' => 2025])->assertSuccessful();

    Mail::assertSent(SeasonFinaleMail::class, fn (SeasonFinaleMail $mail) => $mail->hasTo($players[0]->email) && $mail->seasonYear === 2025);
    expect(NewsletterSend::query()->where('mail_type', 'season-finale-2025')->exists())->toBeTrue();
});

it('всяко писмо има one-click отписване, линк към класирането и подпис на екипа, без F1 в темата', function () {
    seasonFinaleFinished([50, 40, 30, 20]);

    $this->artisan('padok:season-finale')->assertSuccessful();

    $sent = Mail::sent(SeasonFinaleMail::class);
    expect($sent)->toHaveCount(4);

    foreach ($sent as $mail) {
        $html = $mail->render();

        expect($html)
            ->toContain('Спри имейлите')
            ->toContain(route('leaderboard'))
            ->toContain('Екипът на Падок')
            ->and($mail->envelope()->subject)->not->toContain('F1')
            ->and($mail->headers()->text['List-Unsubscribe-Post'])->toBe('List-Unsubscribe=One-Click');
    }
});
