<?php

declare(strict_types=1);

use App\Mail\RaceResultMail;
use App\Models\NewsletterSend;
use App\Models\Prediction;
use App\Models\PredictionScore;
use App\Models\Race;
use App\Models\Season;
use App\Models\User;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Mail;

/*
 * Писмото след кръга — другата половина на уикенда. Праща се САМО на подалите
 * прогноза: то е отговор на тяхно действие, не разпращане. Флагът е изключен,
 * докато политиката за поверителност не изброи и него.
 */

beforeEach(function () {
    Mail::fake();
    config(['features.race_result_mail' => true]);
});

function racePast(): Race
{
    $season = Season::factory()->create(['is_current' => true]);

    return Race::factory()->create([
        'season_id' => $season->id,
        'race_datetime_utc' => now()->subHours(4),
    ]);
}

function scoredPrediction(Race $race, User $user, int $points): Prediction
{
    $prediction = Prediction::factory()->create([
        'race_id' => $race->id,
        'user_id' => $user->id,
    ]);

    PredictionScore::factory()->create([
        'prediction_id' => $prediction->id,
        'points' => $points,
        'breakdown_json' => ['p1' => $points, 'p2' => 0, 'p3' => 0],
    ]);

    return $prediction;
}

it('не праща нищо при изключен флаг', function () {
    config(['features.race_result_mail' => false]);
    $race = racePast();
    scoredPrediction($race, User::factory()->create(), 10);

    $this->artisan('f1:race-result-mail')->assertSuccessful();

    Mail::assertNothingSent();
});

it('праща само на подалите прогноза', function () {
    $race = racePast();
    $predicted = User::factory()->create();
    $silent = User::factory()->create();

    scoredPrediction($race, $predicted, 10);

    $this->artisan('f1:race-result-mail')->assertSuccessful();

    Mail::assertSent(RaceResultMail::class, 1);
    Mail::assertSent(RaceResultMail::class, fn ($mail) => $mail->hasTo($predicted->email));
    Mail::assertNotSent(RaceResultMail::class, fn ($mail) => $mail->hasTo($silent->email));
});

it('носи точките и мястото в кръга', function () {
    $race = racePast();
    $winner = User::factory()->create();

    scoredPrediction($race, $winner, 25);
    scoredPrediction($race, User::factory()->create(), 10);
    scoredPrediction($race, User::factory()->create(), 4);

    $this->artisan('f1:race-result-mail')->assertSuccessful();

    Mail::assertSent(RaceResultMail::class, function ($mail) use ($winner) {
        return $mail->hasTo($winner->email)
            && $mail->points === 25
            && $mail->raceRank === ['rank' => 1, 'total' => 3];
    });
});

it('прескача спрелите имейлите и банатите', function () {
    $race = racePast();

    scoredPrediction($race, User::factory()->create(['email_opt_out_at' => now()]), 10);
    scoredPrediction($race, User::factory()->create(['banned_at' => now()]), 10);

    $this->artisan('f1:race-result-mail')->assertSuccessful();

    Mail::assertNothingSent();
});

it('не праща втори път за същия кръг', function () {
    $race = racePast();
    scoredPrediction($race, User::factory()->create(), 10);

    $this->artisan('f1:race-result-mail')->assertSuccessful();
    Mail::assertSent(RaceResultMail::class, 1);

    $this->artisan('f1:race-result-mail')->assertSuccessful();
    Mail::assertSent(RaceResultMail::class, 1);

    expect(NewsletterSend::where('mail_type', NewsletterSend::TYPE_RACE_RESULT)->count())->toBe(1);
});

it('мълчи за кръг без точкувани прогнози', function () {
    $race = racePast();
    Prediction::factory()->create(['race_id' => $race->id]);

    $this->artisan('f1:race-result-mail')->assertSuccessful();

    Mail::assertNothingSent();
});

it('dry-run не праща и работи при изключен флаг', function () {
    config(['features.race_result_mail' => false]);
    $race = racePast();
    scoredPrediction($race, User::factory()->create(), 10);

    $this->artisan('f1:race-result-mail', ['--dry-run' => true])->assertSuccessful();

    Mail::assertNothingSent();
    expect(NewsletterSend::where('mail_type', NewsletterSend::TYPE_RACE_RESULT)->count())->toBe(0);
});

it('политиката изброява и това писмо', function () {
    // Регресия: флагът не бива да се включва, преди текстът да го споменава.
    // Страницата е Inertia — текстът живее в props, не в сървърния HTML.
    $this->get('/poveritelnost')
        ->assertOk()
        ->assertInertia(function ($page) {
            $flat = json_encode($page->toArray()['props']['sections'] ?? [], JSON_UNESCAPED_UNICODE);

            expect($flat)->toContain('писмо след състезанието с точките от твоята прогноза');
        });
});

/*
 * Only the latest race, only while fresh. The first version picked "the
 * latest scored race not mailed yet"; switched on mid-season with no send
 * history it walked backwards — rounds 14, 13, 12 on three consecutive
 * nights (20–22.09.2026). Times below are UTC; the schedule runs at 21:30
 * Sofia (18:30 UTC in summer time).
 */

function resultMailRaceAt(string $utc): Race
{
    $season = Season::query()->firstWhere('is_current', true)
        ?? Season::factory()->create(['is_current' => true]);

    return Race::factory()->create([
        'season_id' => $season->id,
        'race_datetime_utc' => Carbon::parse($utc, 'UTC'),
    ]);
}

function runResultMailAt(string $utc): void
{
    test()->travelTo(Carbon::parse($utc, 'UTC'));
    test()->artisan('f1:race-result-mail')->assertSuccessful();
}

it('first enable after many races sends nothing about old rounds', function () {
    // Zandvoort, Monza, Madring: all scored, none ever mailed.
    foreach (['2026-08-23 13:00:00', '2026-09-06 13:00:00', '2026-09-13 13:00:00'] as $at) {
        scoredPrediction(resultMailRaceAt($at), User::factory()->create(), 10);
    }

    // The three nights the old version mailed rounds 14, 13 and 12.
    runResultMailAt('2026-09-20 18:30:00');
    runResultMailAt('2026-09-21 18:30:00');
    runResultMailAt('2026-09-22 18:30:00');

    Mail::assertNothingSent();
    expect(NewsletterSend::where('mail_type', NewsletterSend::TYPE_RACE_RESULT)->count())->toBe(0);
});

it('first enable on a race weekend mails that race only, never the backlog', function () {
    $monzaPredictor = User::factory()->create();
    $madringPredictor = User::factory()->create();
    $bakuPredictor = User::factory()->create();

    scoredPrediction(resultMailRaceAt('2026-09-06 13:00:00'), $monzaPredictor, 10);
    scoredPrediction(resultMailRaceAt('2026-09-13 13:00:00'), $madringPredictor, 10);
    $baku = resultMailRaceAt('2026-09-26 11:00:00');
    scoredPrediction($baku, $bakuPredictor, 18);

    runResultMailAt('2026-09-26 18:30:00');
    runResultMailAt('2026-09-27 18:30:00');
    runResultMailAt('2026-09-28 18:30:00');

    Mail::assertSent(RaceResultMail::class, 1);
    Mail::assertSent(RaceResultMail::class, fn ($mail) => $mail->hasTo($bakuPredictor->email) && $mail->race->is($baku));
    Mail::assertNotSent(RaceResultMail::class, fn ($mail) => $mail->hasTo($monzaPredictor->email) || $mail->hasTo($madringPredictor->email));
});

it('waits for scoring, sends once, then stays quiet until the next race', function () {
    $user = User::factory()->create();

    $baku = resultMailRaceAt('2026-09-26 11:00:00');
    $bakuPrediction = Prediction::factory()->create(['race_id' => $baku->id, 'user_id' => $user->id]);

    // Race night: results are not scored yet — nothing, and no send marker.
    runResultMailAt('2026-09-26 18:30:00');
    Mail::assertNothingSent();
    expect(NewsletterSend::where('race_id', $baku->id)->exists())->toBeFalse();

    // Scored the next day: exactly one mail.
    PredictionScore::factory()->create([
        'prediction_id' => $bakuPrediction->id,
        'points' => 12,
        'breakdown_json' => ['p1' => 12],
    ]);
    runResultMailAt('2026-09-27 18:30:00');
    runResultMailAt('2026-09-28 18:30:00');
    runResultMailAt('2026-10-05 18:30:00');
    Mail::assertSent(RaceResultMail::class, 1);

    // Singapore, two weeks later: its own mail, the same night.
    $singapore = resultMailRaceAt('2026-10-11 12:00:00');
    scoredPrediction($singapore, $user, 20);
    runResultMailAt('2026-10-11 18:30:00');

    Mail::assertSent(RaceResultMail::class, 2);
    Mail::assertSent(RaceResultMail::class, fn ($mail) => $mail->race->is($singapore));
});

it('skips a race scored too late to be news', function () {
    scoredPrediction(resultMailRaceAt('2026-09-26 11:00:00'), User::factory()->create(), 10);

    // 79.5 hours after the start: outside the 72-hour window.
    runResultMailAt('2026-09-29 18:30:00');

    Mail::assertNothingSent();
});

it('does not fall back to an older race when the latest one has no predictions', function () {
    scoredPrediction(resultMailRaceAt('2026-09-13 13:00:00'), User::factory()->create(), 10);
    resultMailRaceAt('2026-09-26 11:00:00');

    runResultMailAt('2026-09-26 18:30:00');

    Mail::assertNothingSent();
});

it('still sends for an explicitly named old race', function () {
    $madring = resultMailRaceAt('2026-09-13 13:00:00');
    $user = User::factory()->create();
    scoredPrediction($madring, $user, 10);

    $this->travelTo(Carbon::parse('2026-09-26 18:30:00', 'UTC'));
    $this->artisan('f1:race-result-mail', ['--race' => $madring->id])->assertSuccessful();

    Mail::assertSent(RaceResultMail::class, fn ($mail) => $mail->hasTo($user->email) && $mail->race->is($madring));
});

it('fails loudly on a manual run with an unknown race id', function () {
    $this->artisan('f1:race-result-mail', ['--race' => 999999])
        ->expectsOutputToContain('Няма състезание с ID [999999]')
        ->assertFailed();

    Mail::assertNothingSent();
});
