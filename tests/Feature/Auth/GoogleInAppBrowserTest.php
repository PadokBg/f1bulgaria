<?php

declare(strict_types=1);

/*
 * Google refuses sign-in from the browser inside Instagram, Facebook and the
 * like, with an error page of its own. A guest with a lap to save must not end
 * there, and an ordinary browser must never be taken for one of those.
 */

it('от браузъра вътре в друго приложение връща на формата, вместо към грешката на Google', function (string $userAgent) {
    config(['features.game' => true]);

    $this->get('/register?src=game')->assertSessionHas('url.intended', route('game', absolute: false));

    $this->withHeader('User-Agent', $userAgent)
        ->from('/register?src=game')
        ->get(route('google.redirect'))
        ->assertRedirect('/register?src=game')
        ->assertSessionHasErrors(['email' => 'Google не пуска вход от браузъра вътре в Instagram, Facebook и други приложения. Продължи с имейл или отвори страницата в Chrome или Safari.'])
        // The lap waits in this browser; the way back to it is in the session.
        ->assertSessionHas('url.intended', route('game', absolute: false));

    $this->assertGuest();
})->with([
    'Instagram на iPhone' => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 361.0.0.35.82 (iPhone15,2; iOS 18_1; bg_BG; bg; scale=3.00; 1179x2556; 674117118)',
    'Instagram на Android' => 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240705.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.134 Mobile Safari/537.36 Instagram 339.0.0.30.105 Android (34/14; 420dpi; 1080x2400; Google/google; Pixel 8; shiba; shiba; bg_BG; 620436789)',
    'Facebook на iPhone' => 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.40.108;FBBV/626046412;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBID/phone;FBLC/bg_BG;FBOP/5]',
    'Facebook на Android' => 'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/470.0.0.43.108;]',
    'Messenger на Android' => 'Mozilla/5.0 (Linux; Android 13; SM-A536B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.165 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/470.0.0.27.108;]',
    'Viber' => 'Mozilla/5.0 (Linux; Android 13; SM-A536B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.165 Mobile Safari/537.36 Viber/22.8.0.0',
    'LinkedIn на iPhone' => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.31.6',
    'друго приложение на Android' => 'Mozilla/5.0 (Linux; Android 16; Pixel 10 Build/BP4A.251205.006; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.7499.92 Mobile Safari/537.36',
]);

it('без страница с бутона зад гърба си връща към входа', function (?string $previous) {
    $this->withHeader('User-Agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 339.0.0.30.105');

    if ($previous !== null) {
        $this->from($previous);
    }

    $this->get(route('google.redirect'))
        ->assertRedirect(route('login'))
        ->assertSessionHasErrors('email');
})->with(['нищо' => [null], 'играта' => ['/game'], 'чужд сайт' => ['https://l.instagram.com/']]);

it('обикновен браузър винаги стига до Google', function (string $userAgent) {
    $this->withHeader('User-Agent', $userAgent)
        ->from('/login')
        ->get(route('google.redirect'))
        ->assertRedirectContains('accounts.google.com');
})->with([
    'Chrome на Android' => 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
    'Chrome на iPhone' => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1',
    'Chrome на компютър' => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
    // Telegram's own browser on an iPhone sends exactly this one as well.
    'Safari на iPhone' => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    'Safari на Mac' => 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    'Samsung Internet' => 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
    'Firefox на Android' => 'Mozilla/5.0 (Android 14; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0',
    'Firefox на iPhone' => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/146.0 Mobile/15E148 Safari/605.1.15',
    'Edge' => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
]);
