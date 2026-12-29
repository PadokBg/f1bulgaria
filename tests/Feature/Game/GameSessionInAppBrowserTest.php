<?php

declare(strict_types=1);

use App\Models\GameSession;
use App\Models\GameVisit;
use App\Models\User;
use Illuminate\Support\Str;

/*
 * Story and channel traffic opens the game inside Instagram, Facebook,
 * Messenger or Telegram, where fullscreen, sharing and audio behave
 * differently (critic C1.6a). Guest visits already carried the in-app
 * browser; a signed-in player's session now carries it too, in
 * game_sessions.context.in_app, read by the server from the user agent with
 * the same detector, so the two populations can be compared.
 */

beforeEach(function () {
    config(['features.game' => true]);
});

const IN_APP_TEST_INSTAGRAM_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240705.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.134 Mobile Safari/537.36 Instagram 339.0.0.30.105 Android (34/14; 420dpi; 1080x2400; Google/google; Pixel 8; shiba; shiba; bg_BG; 620436789)';

const IN_APP_TEST_TELEGRAM_UA = 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.135 Mobile Safari/537.36 Telegram-Android/11.9.0 (Samsung SM-A155M; Android 14; SDK 34; AVERAGE)';

const IN_APP_TEST_SAFARI_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/** @return array<string, mixed> */
function inAppSessionPayload(array $context = ['browser' => 'chrome', 'os' => 'android']): array
{
    return ['client_id' => (string) Str::uuid(), 'track' => 'monza', 'device' => 'mobile', 'mode' => 'solo', 'context' => $context];
}

it('пази вградения браузър към каране от регистриран играч', function (string $userAgent, string $inApp) {
    $id = $this->actingAs(User::factory()->create())
        ->withHeader('User-Agent', $userAgent)
        ->postJson(route('game.session.store'), inAppSessionPayload())
        ->assertCreated()
        ->json('id');

    expect(GameSession::find($id)->context)
        ->toMatchArray(['browser' => 'chrome', 'os' => 'android', 'in_app' => $inApp]);
})->with([
    'Instagram' => [IN_APP_TEST_INSTAGRAM_UA, 'instagram'],
    'Telegram Android' => [IN_APP_TEST_TELEGRAM_UA, 'telegram'],
    'Safari' => [IN_APP_TEST_SAFARI_UA, 'none'],
]);

it('не вярва на вградения браузър, изпратен от страницата', function () {
    $id = $this->actingAs(User::factory()->create())
        ->withHeader('User-Agent', IN_APP_TEST_SAFARI_UA)
        ->postJson(route('game.session.store'), inAppSessionPayload(['browser' => 'safari', 'in_app' => 'instagram']))
        ->assertCreated()
        ->json('id');

    expect(GameSession::find($id)->context['in_app'])->toBe('none');
});

it('записва вградения браузър и когато страницата не прати контекст', function () {
    $id = $this->actingAs(User::factory()->create())
        ->withHeader('User-Agent', IN_APP_TEST_INSTAGRAM_UA)
        ->postJson(route('game.session.store'), [
            'client_id' => (string) Str::uuid(), 'track' => 'monza', 'device' => 'mobile', 'mode' => 'solo',
        ])
        ->assertCreated()
        ->json('id');

    expect(GameSession::find($id)->context)->toBe(['in_app' => 'instagram']);
});

it('все още отхвърля контекст, който не е обект', function () {
    $this->actingAs(User::factory()->create())
        ->postJson(route('game.session.store'), inAppSessionPayload())
        ->assertCreated();

    $this->actingAs(User::factory()->create())
        ->postJson(route('game.session.store'), [...inAppSessionPayload(), 'context' => 'instagram'])
        ->assertUnprocessable()
        ->assertJsonValidationErrors('context');
});

it('дава една и съща стойност за сесията и за посещението от същия браузър', function () {
    $user = User::factory()->create();

    $this->actingAs($user)->withHeader('User-Agent', IN_APP_TEST_TELEGRAM_UA)
        ->postJson(route('game.visit.store'), ['kind' => 'view', 'device' => 'mobile'])
        ->assertNoContent();

    $id = $this->actingAs($user)->withHeader('User-Agent', IN_APP_TEST_TELEGRAM_UA)
        ->postJson(route('game.session.store'), inAppSessionPayload())
        ->json('id');

    expect(GameVisit::query()->sole()->in_app)->toBe('telegram')
        ->and(GameSession::find($id)->context['in_app'])->toBe('telegram');
});
