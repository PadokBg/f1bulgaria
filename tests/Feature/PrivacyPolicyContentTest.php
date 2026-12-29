<?php

declare(strict_types=1);

use Inertia\Testing\AssertableInertia as Assert;

/*
 * What the privacy policy promises has to match what the code does. These
 * checks pin the statements the growth work depends on: cookieless
 * attribution, the game failure beacon, Plausible as the one analytics
 * processor, and the user-facing name of the game.
 */

/**
 * @return string the whole policy as one string
 */
function privacyPolicyText(): string
{
    $text = '';

    test()->get(route('privacy'))
        ->assertOk()
        ->assertInertia(function (Assert $page) use (&$text) {
            $text = json_encode($page->toArray()['props']['sections'], JSON_UNESCAPED_UNICODE);
        });

    return $text;
}

it('описва етикетите на линковете и вградените браузъри, без бисквитки', function () {
    $text = privacyPolicyText();

    expect($text)
        ->toContain('utm_source, utm_medium, utm_campaign и utm_content')
        ->toContain('параметър src')
        ->toContain('Facebook, Instagram, Messenger, Telegram, Viber или TikTok')
        ->toContain('не се пази в бисквитка')
        // Narrow on purpose: the web server's access log still sees the URL.
        ->toContain('fbclid и gclid не записваме към посещенията')
        ->toContain('законният ни интерес');
});

it('описва докъде стига гостът в играта и че споделянето се отбелязва и с акаунт', function () {
    // GameVisit::STEP_KINDS: sector1 and lap are guest-only, share is anyone's.
    expect(privacyPolicyText())
        ->toContain('докъде стига гостът в играта (първи сектор, завършена обиколка, споделяне)')
        ->toContain('споделянето отбелязваме и когато си с акаунт');
});

it('описва първата минута в играта и действията след каране, закръглено', function () {
    // W4.18: what game_visits.data and the run's events now keep (time to
    // load, the first minute, the sound at a run's end) and the new kinds.
    expect(privacyPolicyText())
        ->toContain('времето за зареждане на играта и на файловете ѝ, броя на графичните програми, най-дългия кадър и колко пъти играта сама е сменила качеството на графиката през първата минута')
        ->toContain('състоянието и модела на звука в края на карането и дали е бил заглушен')
        ->toContain('При старта на госта пазим и времето за зареждане на играта и на файловете ѝ')
        ->toContain('времената са закръглени')
        ->toContain('Със или без акаунт отбелязваме и дали страницата е затворена, докато играта се зарежда')
        ->toContain('повторение, направена снимка, споделена картинка за Story или записан клип')
        ->toContain('дали е споделен, изтеглен или не се е получил')
        ->toContain('докъде стигат те в нея и колко бързо тя се зарежда и върви');
});

it('описва сигнала за грешки в играта и срока му от 90 дни', function () {
    expect(privacyPolicyText())
        ->toContain('Грешки в играта')
        ->toContain('браузър и операционна система без версия')
        ->toContain('размер на екрана')
        ->toContain('ориентацията на екрана')
        ->toContain('WebGL2')
        ->toContain('семейството на графичния процесор')
        ->toContain('псевдонимен дневен хеш')
        ->toContain('трие се след 90 дни')
        // W5.4: the page's report of a recovery after a lost graphics context (rebuild_ms).
        ->toContain('колко време е отнело възстановяването');
});

it('обобщението на всяко каране изброява и графичния процесор, който играта вече пази', function () {
    // StoreGameSessionRequest keeps gpu_family and render_tier in game_sessions.context for good.
    expect(privacyPolicyText())
        ->toContain('размер на екрана, настройките и нивото на графиката и семейството на графичния процесор) остава');
});

it('казва, че и каранията с акаунт пазят вградения браузър', function () {
    // StoreGameSessionRequest adds context.in_app (InAppBrowser) to every session.
    expect(privacyPolicyText())
        ->toContain('семейството на графичния процесор, дали играта е отворена във вградения браузър на Facebook, Instagram, Messenger, Telegram, Viber или TikTok)')
        ->toContain('операционна система без версия, вградения браузър, ако има такъв, размер на екрана');
});

it('назовава Plausible и Bunny Fonts като обработващи и остава без аналитични бисквитки', function () {
    expect(privacyPolicyText())
        ->toContain('Plausible Analytics (Plausible Insights OÜ, Естония, ЕС)')
        ->toContain('Bunny Fonts (BunnyWay d.o.o., Словения, ЕС)')
        ->toContain('Не използваме рекламни, аналитични или проследяващи бисквитки');
});

it('описва регистрацията: псевдоним, 16 години, етикет и кратко име', function () {
    expect(privacyPolicyText())
        ->toContain('име или псевдоним')
        ->toContain('навършени 16 години')
        ->toContain('„Иван П.“');
});

it('нарича играта „игра“, не „симулатор“', function () {
    expect(mb_strtolower(privacyPolicyText()))->not->toContain('симулатор');
});

it('пази затворения списък с писма непроменен', function () {
    // The list is a promise: any new mail type is a policy change first.
    expect(privacyPolicyText())->toContain(
        'седмичен рекап, preview на състезателния уикенд, подсещане за неподадена прогноза, писмо след състезанието с точките от твоята прогноза'
    );
});

it('условията изискват навършени 16 години за акаунт', function () {
    $this->get(route('terms'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->where('sections.1.items.0', 'да създаваш акаунт само ако имаш навършени 16 години;'));
});

it('назовава всеки външен хост, от който се зарежда всяка страница', function () {
    // Each host the layout loads on every page sees the visitor's IP, so each
    // one must be in the processor list. A new host fails here until named.
    $processors = [
        'fonts.bunny.net' => 'Bunny Fonts',
    ];

    preg_match_all('#https://([a-z0-9.-]+)#i', file_get_contents(resource_path('views/app.blade.php')), $matches);
    $policy = privacyPolicyText();

    foreach (array_unique($matches[1]) as $host) {
        expect($processors)->toHaveKey($host)
            ->and($policy)->toContain($processors[$host]);
    }
});
