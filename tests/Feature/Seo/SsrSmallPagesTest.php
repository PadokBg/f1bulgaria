<?php

declare(strict_types=1);

use App\Models\Race;
use App\Models\Season;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;

/*
 * What four small components draw, read from the server's own drawing of the
 * page. Needs the SSR daemon on a fresh build, like SsrSmokeTest; skipped
 * without it.
 */

beforeEach(function () {
    config()->set('inertia.ssr.enabled', true);

    try {
        $healthy = Http::timeout(2)->get(config('inertia.ssr.url').'/health')->successful();
    } catch (Throwable) {
        $healthy = false;
    }

    if (! $healthy) {
        test()->markTestSkipped('SSR демонът не върви — пусни `php artisan inertia:start-ssr`.');
    }
});

/** Only what SSR drew in <body>, without the JSON copy of the props. */
function ssrDrawnPage(string $uri): string
{
    $body = Str::between((string) test()->get($uri)->assertOk()->getContent(), '<body', '</body>');

    return (string) preg_replace('/\sdata-page="[^"]*"/', '', $body);
}

it('draws the strip of the coming game on the home page, and none for the open game', function () {
    $this->travelTo('2026-12-30 08:30:00');
    config(['features.game' => false, 'features.game_opens_at' => '2027-01-11T10:30']);

    expect(ssrDrawnPage('/'))
        ->toContain('На 11 януари пистите оживяват')
        ->toContain('href="/game?src=home"');

    config(['features.game' => true]);

    expect(ssrDrawnPage('/'))->not->toContain('пистите оживяват');
});

it('shows a guest no dead prediction form after the deadline', function (int $days, bool $closed) {
    $race = Race::factory()->create(['race_datetime_utc' => now()->addDays($days), 'qualifying_datetime_utc' => now()->addDays($days)->subDay()]);
    $rendered = ssrDrawnPage(route('races.show', $race));

    expect(str_contains($rendered, 'Прогнозите за този кръг са заключени.'))->toBe($closed)
        ->and(str_contains($rendered, 'Регистрирай се и подай прогноза'))->toBe(! $closed)
        ->and(str_contains($rendered, '<select'))->toBe(! $closed);
})->with(['finished' => [-7, true], 'ahead' => [7, false]]);

it('says in words that a season has no results yet', function () {
    Season::factory()->create(['year' => 2027, 'is_current' => true]);

    expect(ssrDrawnPage('/standings'))
        ->toContain('През сезон 2027 още няма резултати.')
        ->not->toContain('<table');
});

it('leaves out the frame for the circuit when there is none to draw', function () {
    expect(ssrDrawnPage('/'))
        ->toContain('Сезонът приключи')
        ->not->toContain('border-dashed')
        ->not->toContain('lg:grid-cols-2');
});
