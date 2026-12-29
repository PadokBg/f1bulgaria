<?php

declare(strict_types=1);

use App\Models\Prediction;
use App\Models\Race;
use App\Models\Season;
use App\Models\User;
use App\Services\Predictions\PredictionCtaService;
use Carbon\CarbonImmutable;
use Illuminate\Support\Carbon;

/*
 * The invitation to predict the coming round, shared by the home banner and
 * the game (W5.11). When it stays quiet matters as much as when it speaks: a
 * reminder of something already done, or of a round that no longer accepts
 * predictions, teaches people to ignore it.
 */

beforeEach(function () {
    config(['predictions.lock_minutes_before_qualifying' => 5]);
    // Wednesday 02.09.2026: Monza's weekend is ahead, Zandvoort's is behind.
    $this->travelTo(Carbon::parse('2026-09-02 10:00:00', 'UTC'));
});

/**
 * Zandvoort (run) and Monza (next), with explicit qualifying times: the
 * factory derives them from its own random date.
 *
 * @return array{zandvoort: Race, monza: Race}
 */
function ctaServiceCalendar(): array
{
    $season = Season::factory()->create(['year' => 2026, 'is_current' => true]);

    return [
        'zandvoort' => Race::factory()->create([
            'season_id' => $season->id,
            'jolpica_id' => 'zandvoort',
            'round' => 14,
            'race_datetime_utc' => '2026-08-23 13:00:00',
            'qualifying_datetime_utc' => '2026-08-22 13:00:00',
        ]),
        'monza' => Race::factory()->create([
            'season_id' => $season->id,
            'jolpica_id' => 'monza',
            'round' => 15,
            'race_datetime_utc' => '2026-09-06 13:00:00',
            'qualifying_datetime_utc' => '2026-09-05 14:00:00',
        ]),
    ];
}

it('кани играч без прогноза към формата за следващия кръг', function () {
    $monza = ctaServiceCalendar()['monza'];

    $cta = app(PredictionCtaService::class)->next(User::factory()->create());

    expect($cta)->toHaveKeys(['race', 'url', 'lockAt', 'guest'])
        ->and($cta['race']->is($monza))->toBeTrue()
        ->and($cta['url'])->toBe(route('races.show', $monza))
        ->and($cta['guest'])->toBeFalse()
        ->and($cta['lockAt'])->toBeInstanceOf(CarbonImmutable::class)
        // Five minutes before qualifying.
        ->and($cta['lockAt']->utc()->toIso8601String())->toBe('2026-09-05T13:55:00+00:00');
});

it('кани госта към регистрация, не към формата', function () {
    $monza = ctaServiceCalendar()['monza'];

    $cta = app(PredictionCtaService::class)->next(null);

    expect($cta['race']->is($monza))->toBeTrue()
        ->and($cta['url'])->toBe(route('register'))
        ->and($cta['guest'])->toBeTrue();
});

it('мълчи пред играч, който вече е прогнозирал, но не и пред другите', function () {
    $monza = ctaServiceCalendar()['monza'];
    $predicted = User::factory()->create();
    Prediction::factory()->create(['user_id' => $predicted->id, 'race_id' => $monza->id]);
    $service = app(PredictionCtaService::class);

    expect($service->next($predicted))->toBeNull()
        ->and($service->next(User::factory()->create()))->not->toBeNull()
        ->and($service->next(null))->not->toBeNull();
});

it('не пази отговора: прогноза отпреди миг го заглушава', function () {
    $monza = ctaServiceCalendar()['monza'];
    $user = User::factory()->create();
    $service = app(PredictionCtaService::class);

    expect($service->next($user))->not->toBeNull();

    Prediction::factory()->create(['user_id' => $user->id, 'race_id' => $monza->id]);

    expect($service->next($user))->toBeNull();
});

it('мълчи от момента на заключването', function () {
    ctaServiceCalendar();
    $user = User::factory()->create();
    $service = app(PredictionCtaService::class);

    $this->travelTo(Carbon::parse('2026-09-05 13:54:59', 'UTC'));

    expect($service->next($user))->not->toBeNull();

    $this->travelTo(Carbon::parse('2026-09-05 13:55:00', 'UTC'));

    expect($service->next($user))->toBeNull()
        ->and($service->next(null))->toBeNull();
});

it('мълчи, когато няма предстоящ кръг', function () {
    // The off-season before the next calendar is synced.
    ctaServiceCalendar();
    $this->travelTo(Carbon::parse('2026-12-10 12:00:00', 'UTC'));

    expect(app(PredictionCtaService::class)->next(User::factory()->create()))->toBeNull()
        ->and(app(PredictionCtaService::class)->next(null))->toBeNull();
});

it('остава отворено без краен срок, докато квалификацията не е обявена', function () {
    $monza = ctaServiceCalendar()['monza'];
    $monza->update(['qualifying_datetime_utc' => null]);

    $cta = app(PredictionCtaService::class)->next(null);

    expect($cta['race']->is($monza))->toBeTrue()
        ->and($cta['lockAt'])->toBeNull();
});

it('ползва кръга, който викащият вече държи, и чете потребителя само от аргумента', function () {
    $calendar = ctaServiceCalendar();
    $user = User::factory()->create();
    $service = app(PredictionCtaService::class);

    // The home page passes its hero's race; no race, no invitation.
    expect($service->forRace(null, $user))->toBeNull()
        ->and($service->forRace($calendar['monza'], $user)['url'])->toBe(route('races.show', $calendar['monza']))
        // A round already locked stays quiet whoever asks.
        ->and($service->forRace($calendar['zandvoort'], $user))->toBeNull();

    // Never read from the request: a guest call while someone is signed in
    // is still the guest variant.
    $this->actingAs($user);

    expect($service->next(null)['guest'])->toBeTrue();
});
