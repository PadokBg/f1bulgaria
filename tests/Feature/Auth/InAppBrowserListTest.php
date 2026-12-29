<?php

declare(strict_types=1);

use App\Support\InAppBrowser;

/*
 * The page knows a browser inside another app by a list of its own
 * (resources/js/utils/inAppBrowser.js): the Google button goes there, and the
 * game offers Chrome. The server's list (App\Support\InAppBrowser) decides
 * what the statistics record and where Google sign-in is turned away. A name
 * that only one of them knows leaves a button that ends on an error page.
 */
it('знае същите вградени браузъри и на страницата, и на сървъра', function (string $userAgent, bool $inApp) {
    $source = (string) file_get_contents(resource_path('js/utils/inAppBrowser.js'));

    expect(preg_match('~const IN_APP_BROWSER = (/.+/i);~', $source, $pattern))->toBe(1)
        ->and(preg_match($pattern[1], $userAgent) === 1)->toBe($inApp)
        ->and(InAppBrowser::detect($userAgent) !== InAppBrowser::NONE)->toBe($inApp);
})->with([
    'Instagram, iPhone' => ['Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/23B85 Instagram 400.0.0 (iPhone17,1; iOS 19_1; bg_BG)', true],
    'Facebook, iPhone' => ['Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/23B85 [FBAN/FBIOS;FBAV/530.0.0;]', true],
    'Facebook, Android' => ['Mozilla/5.0 (Linux; Android 16; Pixel 10; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/530.0.0;]', true],
    'Messenger, Android' => ['Mozilla/5.0 (Linux; Android 16; Pixel 10; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/530.0.0;]', true],
    'Messenger Lite' => ['Mozilla/5.0 (Linux; Android 16) MessengerLite/330.0', true],
    'Telegram, Android' => ['Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36 Telegram-Android/12.0.0', true],
    'Viber' => ['Mozilla/5.0 (Linux; Android 16; wv) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36 Viber/25.0', true],
    'TikTok' => ['Mozilla/5.0 (Linux; Android 16; wv) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36 musical_ly_2024 BytedanceWebview/d8a21c6', true],
    'LinkedIn, iPhone' => ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.31.6', true],
    'an app without a name, Android' => ['Mozilla/5.0 (Linux; Android 16; Pixel 10 Build/BP4A.251205.006; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.7499.92 Mobile Safari/537.36', true],
    'the Google app, Android' => ['Mozilla/5.0 (Linux; Android 16; Pixel 10 Build/BP4A.251205.006; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.7499.92 Mobile Safari/537.36 GSA/16.50.51.ve.arm64', false],
    'Opera Mini, Android' => ['Mozilla/5.0 (Linux; Android 16; Pixel 10 Build/BP4A.251205.006; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.7499.92 Mobile Safari/537.36 OPR/95.0.2254.78462', false],
    'Safari, iPhone' => ['Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1', false],
    'Chrome, Android' => ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', false],
    'Chrome, Windows' => ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', false],
]);
