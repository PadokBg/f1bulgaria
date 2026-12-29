<?php

declare(strict_types=1);

use App\Models\GameVisit;
use App\Models\User;
use App\Support\InAppBrowser;

/*
 * Cookieless attribution (growth plan §7.1): the page reads `src`/`utm_*`
 * and the linked track from its own URL on mount and sends them with that
 * page load's visit POSTs. The server keeps only clean short labels, never
 * lets a bad label cost the visit, and derives the in-app browser itself.
 */

beforeEach(function () {
    config(['features.game' => true]);
});

const ATTRIBUTION_TEST_CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

it('пази вътрешния етикет src към отварянето', function () {
    $this->withHeader('User-Agent', ATTRIBUTION_TEST_CHROME_UA)
        ->postJson(route('game.visit.store'), ['kind' => 'view', 'device' => 'desktop', 'src' => 'home'])
        ->assertNoContent();

    $visit = GameVisit::query()->sole();

    expect($visit->src)->toBe('home')
        ->and($visit->utm_source)->toBeNull()
        ->and($visit->landing)->toBeNull()
        // 'none', not NULL: NULL is left to the rows from before the field.
        ->and($visit->in_app)->toBe('none');
});

it('пази utm етикетите и пистата от линка, без да приема идентификатори на кликове', function () {
    $this->withHeader('User-Agent', ATTRIBUTION_TEST_CHROME_UA)
        ->postJson(route('game.visit.store'), [
            'kind' => 'view',
            'device' => 'mobile',
            'utm_source' => 'facebook',
            'utm_medium' => 'paid',
            'utm_campaign' => 'gp-mexico-2026',
            'utm_content' => 'b',
            'landing' => 'red_bull_ring',
            'fbclid' => 'IwAR3xYz',
            'gclid' => 'Cj0KCQ',
        ])
        ->assertNoContent();

    $visit = GameVisit::query()->sole();

    expect($visit->only(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'landing']))->toBe([
        'utm_source' => 'facebook',
        'utm_medium' => 'paid',
        'utm_campaign' => 'gp-mexico-2026',
        'utm_content' => 'b',
        'landing' => 'red_bull_ring',
    ])
        ->and(json_encode($visit->getAttributes()))->not->toContain('IwAR3xYz')
        ->and(json_encode($visit->getAttributes()))->not->toContain('Cj0KCQ');
});

it('нормализира етикетите — малки букви, тирета вместо интервали', function () {
    $this->postJson(route('game.visit.store'), [
        'kind' => 'view',
        'device' => 'desktop',
        'utm_source' => '  Facebook ',
        'utm_campaign' => 'Game Test Oct',
        'landing' => 'MONZA',
    ])->assertNoContent();

    $visit = GameVisit::query()->sole();

    expect($visit->utm_source)->toBe('facebook')
        ->and($visit->utm_campaign)->toBe('game-test-oct')
        ->and($visit->landing)->toBe('monza');
});

it('изхвърля лош етикет, но пак брои посещението', function (array $labels) {
    $this->postJson(route('game.visit.store'), ['kind' => 'view', 'device' => 'desktop', ...$labels])
        ->assertNoContent();

    $visit = GameVisit::query()->sole();

    expect($visit->src)->toBeNull()
        ->and($visit->utm_source)->toBeNull()
        ->and($visit->utm_campaign)->toBeNull()
        ->and($visit->landing)->toBeNull();
})->with([
    'имейл в етикета' => [['utm_source' => 'ivan@mail.bg']],
    'html' => [['src' => '<script>alert(1)</script>']],
    'кирилица' => [['utm_campaign' => 'реклама']],
    'твърде дълъг src' => [['src' => str_repeat('a', 33)]],
    'твърде дълга кампания' => [['utm_campaign' => str_repeat('b', 65)]],
    'масив вместо текст' => [['utm_source' => ['facebook']]],
    'непозната писта' => [['landing' => 'nordschleife']],
    'празен етикет' => [['src' => '   ']],
]);

it('пази етикетите и на гост-старта от същото зареждане', function () {
    $this->postJson(route('game.visit.store'), [
        'kind' => 'start',
        'track' => 'spa',
        'device' => 'desktop',
        'utm_source' => 'telegram',
        'landing' => 'baku',
    ])->assertNoContent();

    $start = GameVisit::query()->where('kind', GameVisit::KIND_START)->sole();

    expect($start->track_slug)->toBe('spa')
        ->and($start->utm_source)->toBe('telegram')
        ->and($start->landing)->toBe('baku');
});

it('пази етикета и към отварянето на регистриран играч', function () {
    $this->actingAs(User::factory()->create())
        ->postJson(route('game.visit.store'), ['kind' => 'view', 'device' => 'desktop', 'src' => 'prediction'])
        ->assertNoContent();

    expect(GameVisit::query()->sole()->src)->toBe('prediction');
});

it('разпознава вградения браузър по идентификацията', function (string $userAgent, string $inApp) {
    $this->withHeader('User-Agent', $userAgent)
        ->postJson(route('game.visit.store'), ['kind' => 'view', 'device' => 'mobile'])
        ->assertNoContent();

    expect(GameVisit::query()->sole()->in_app)->toBe($inApp);
})->with([
    'Facebook iOS' => ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.40.108;FBBV/626046412;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBID/phone;FBLC/bg_BG;FBOP/5]', 'facebook'],
    'Facebook Android' => ['Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/470.0.0.43.108;]', 'facebook'],
    'Instagram Android' => ['Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240705.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.134 Mobile Safari/537.36 Instagram 339.0.0.30.105 Android (34/14; 420dpi; 1080x2400; Google/google; Pixel 8; shiba; shiba; bg_BG; 620436789)', 'instagram'],
    'Messenger iOS' => ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 LightSpeed [FBAN/MessengerLiteForiOS;FBAV/470.0.0.29.107;FBBV/626046412;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBID/phone;FBLC/bg_BG;FBOP/0]', 'messenger'],
    'Messenger Android' => ['Mozilla/5.0 (Linux; Android 13; SM-A536B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.165 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/470.0.0.27.108;]', 'messenger'],
    'Telegram Android' => ['Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.135 Mobile Safari/537.36 Telegram-Android/11.9.0 (Samsung SM-A155M; Android 14; SDK 34; AVERAGE)', 'telegram'],
    'Viber' => ['Mozilla/5.0 (Linux; Android 13; SM-A536B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.165 Mobile Safari/537.36 Viber/22.8.0.0', 'viber'],
    'TikTok' => ['Mozilla/5.0 (Linux; Android 14; SM-A546B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.147 Mobile Safari/537.36 trill_350304 JsSdk/1.0 NetType/WIFI AppName/musical_ly app_version/35.3.4 BytedanceWebview/d8a21c6', 'tiktok'],
    'LinkedIn iOS' => ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.31.6', 'linkedin'],
    'друго приложение Android' => ['Mozilla/5.0 (Linux; Android 16; Pixel 10 Build/BP4A.251205.006; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.7499.92 Mobile Safari/537.36', 'webview'],
    'обикновен Chrome' => [ATTRIBUTION_TEST_CHROME_UA, 'none'],
    'Safari на iPhone' => ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', 'none'],
]);

it('не брои прегледа на линка от Telegram, но брои тапа от канала', function () {
    $this->withHeader('User-Agent', 'TelegramBot (like TwitterBot)')
        ->postJson(route('game.visit.store'), ['kind' => 'view', 'device' => 'mobile', 'utm_source' => 'telegram'])
        ->assertNoContent();

    expect(GameVisit::query()->count())->toBe(0);

    $this->withHeader('User-Agent', 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.135 Mobile Safari/537.36 Telegram-Android/11.9.0 (Samsung SM-A155M; Android 14; SDK 34; AVERAGE)')
        ->postJson(route('game.visit.store'), ['kind' => 'view', 'device' => 'mobile', 'utm_source' => 'telegram'])
        ->assertNoContent();

    $visit = GameVisit::query()->sole();

    expect($visit->utm_source)->toBe('telegram')->and($visit->in_app)->toBe('telegram');
});

it('разпознава вградения браузър и без HTTP заявка', function () {
    expect(InAppBrowser::detect(null))->toBe(InAppBrowser::NONE)
        ->and(InAppBrowser::detect(''))->toBe(InAppBrowser::NONE)
        ->and(InAppBrowser::values())->toBe(['instagram', 'messenger', 'facebook', 'telegram', 'viber', 'tiktok', 'linkedin', 'webview', 'none']);
});
