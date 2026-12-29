<?php

declare(strict_types=1);

use App\Models\User;
use Illuminate\Support\Facades\Http;

/*
 * What the browser can take over from the server's drawing. Needs the SSR
 * daemon on a fresh build, like SsrSmokeTest; skipped without it.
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

/*
 * A <Teleport> in the first drawing: @inertia prints none of what it holds, and
 * in the browser Vue then takes the whole #app off the page (every direct load
 * of /game, 25.12.2026). Its condition belongs on the <Teleport> itself, false
 * at first; lobby-components-selftest reads the same from the templates.
 */
it('рисува страница без <Teleport>, за да не изчезне в браузъра', function (string $uri, bool $signedIn) {
    config(['features.game' => true]);

    if ($signedIn) {
        $this->actingAs(User::factory()->create(['is_admin' => true]));
    }

    expect($this->get($uri)->assertOk()->getContent())
        ->toContain('<main ')
        ->not->toContain('<!--teleport start-->');
})->with(['/', '/game', '/game?track=monza', '/calendar', '/standings', '/leaderboard', '/news', '/circuits', '/terminologiya'])
    ->with(['гост' => false, 'админ' => true]);
