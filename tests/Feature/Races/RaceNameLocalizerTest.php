<?php

declare(strict_types=1);

use App\Models\Race;
use App\Services\Races\RaceNameLocalizer;
use Illuminate\Support\Carbon;
use Inertia\Testing\AssertableInertia as Assert;

function localizer(): RaceNameLocalizer
{
    return app(RaceNameLocalizer::class);
}

it('превежда известните състезания по jolpica_id', function () {
    expect(localizer()->localize('albert_park', 'Australian Grand Prix'))->toBe('Гран при на Австралия')
        ->and(localizer()->localize('monaco', 'Monaco Grand Prix'))->toBe('Гран при на Монако')
        ->and(localizer()->localize('spa', 'Belgian Grand Prix'))->toBe('Гран при на Белгия');
});

it('пада към оригиналното име за непознати/липсващи', function () {
    expect(localizer()->localize('unknown_circuit', 'Some Grand Prix'))->toBe('Some Grand Prix')
        ->and(localizer()->localize(null, 'Fallback GP'))->toBe('Fallback GP');
});

it('конфигът покрива активните писти', function () {
    $names = config('race-names-bg');
    expect($names)->toHaveKeys(['albert_park', 'monaco', 'silverstone', 'monza', 'suzuka', 'spa', 'interlagos', 'yas_marina'])
        ->and(count($names))->toBeGreaterThanOrEqual(24);
});

it('прилага изключението по сезон за 2026: Каталуния е Барселона, Мадрид е Испания', function () {
    // Jolpica връща „Barcelona Grand Prix“ за кръг 7 (catalunya) и
    // „Spanish Grand Prix“ за кръг 14 (madring) през 2026.
    expect(localizer()->localize('catalunya', 'Barcelona Grand Prix', 2026))->toBe('Гран при на Барселона')
        ->and(localizer()->localize('madring', 'Spanish Grand Prix', 2026))->toBe('Гран при на Испания');
});

it('не пипа сезоните преди 2026 — Каталуния си остава Испания', function () {
    expect(localizer()->localize('catalunya', 'Spanish Grand Prix', 2025))->toBe('Гран при на Испания')
        ->and(localizer()->localize('catalunya', 'Spanish Grand Prix', 1991))->toBe('Гран при на Испания')
        // Без подадена година се ползва картата — така се държат старите извиквания.
        ->and(localizer()->localize('catalunya', 'Spanish Grand Prix'))->toBe('Гран при на Испания');
});

it('forRace чете годината от датата на състезанието', function () {
    $race = new Race;
    $race->jolpica_id = 'catalunya';
    $race->name = 'Barcelona Grand Prix';
    $race->race_datetime_utc = Carbon::parse('2026-06-14 13:00:00');

    expect(localizer()->forRace($race))->toBe('Гран при на Барселона');

    $race->race_datetime_utc = Carbon::parse('2025-06-01 13:00:00');

    expect(localizer()->forRace($race))->toBe('Гран при на Испания');
});

it('forRace пада към картата, ако състезанието няма дата', function () {
    $race = new Race;
    $race->jolpica_id = 'madring';
    $race->name = 'Spanish Grand Prix';

    expect(localizer()->forRace($race))->toBe('Гран при на Мадрид');
});

it('казва мястото на български, а когато пистата и държавата са една дума, само веднъж', function (?string $jolpicaId, string $circuit, string $country, string $place) {
    $race = new Race(['jolpica_id' => $jolpicaId, 'circuit' => $circuit, 'country' => $country]);

    expect(localizer()->place($race))->toBe($place);
})->with([
    'Лас Вегас' => ['vegas', 'Las Vegas Strip Street Circuit', 'United States', 'Лас Вегас, САЩ'],
    'другото изписване' => ['americas', 'Circuit of the Americas', 'USA', 'Остин, САЩ'],
    'Монако' => ['monaco', 'Circuit de Monaco', 'Monaco', 'Монако'],
    'писта извън играта' => ['madring', 'Madring', 'Spain', 'Мадрид, Испания'],
    'стара писта' => ['hockenheimring', 'Hockenheimring', 'Germany', 'Hockenheimring, Германия'],
    'непозната държава' => ['nyama', 'Some Circuit', 'Testland', 'Some Circuit, Testland'],
    'без данни' => [null, '', '', ''],
]);

it('има българско място за всяка писта, чието Гран при има българско име, и за всяка държава от календара', function () {
    $circuits = collect(config('race-names-bg'))->except('overrides')->keys();
    // As Jolpica spells them in the calendars of 2025 and 2026.
    $countries = [
        'Australia', 'Austria', 'Azerbaijan', 'Bahrain', 'Belgium', 'Brazil', 'Canada', 'China', 'Hungary', 'Italy', 'Japan',
        'Malaysia', 'Mexico', 'Monaco', 'Netherlands', 'Qatar', 'Saudi Arabia', 'Singapore', 'Spain', 'UAE', 'UK', 'USA',
    ];

    $latin = $circuits->map(fn (string $id): string => localizer()->place(new Race(['jolpica_id' => $id, 'circuit' => 'Latin', 'country' => 'USA'])))
        ->merge(collect($countries)->map(fn (string $country): string => localizer()->place(new Race(['jolpica_id' => 'monza', 'circuit' => 'Latin', 'country' => $country]))))
        ->filter(fn (string $place): bool => preg_match('/[A-Za-z]/', $place) === 1);

    expect($circuits)->toContain('vegas', 'madring', 'sepang')
        ->and($latin->values()->all())->toBe([]);
});

it('страницата на кръга показва българското място и пази английските имена за другите', function () {
    $race = Race::factory()->create([
        'jolpica_id' => 'vegas',
        'circuit' => 'Las Vegas Strip Street Circuit',
        'country' => 'United States',
    ]);

    $this->get(route('races.show', $race))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('place', 'Лас Вегас, САЩ')
            ->where('race.circuit', 'Las Vegas Strip Street Circuit')
            ->where('race.country', 'United States'));

    expect(file_get_contents(resource_path('js/Pages/Races/Show.vue')))
        ->toContain('{{ place }}')
        ->not->toContain('{{ race.country }}');
});
