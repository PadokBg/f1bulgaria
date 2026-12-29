<?php

declare(strict_types=1);

use App\Enums\NewsStatus;
use App\Models\TeamNewsItem;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;

/**
 * Проверява, че SSR наистина слага съдържание в първоначалния HTML.
 *
 * Изисква жив демон (`php artisan inertia:start-ssr`) — иначе се пропуска,
 * за да не вали CI. Пусни ръчно след `npm run build`, когато пипаш SSR
 * или вдигаш версията на vue.
 */
beforeEach(function () {
    config()->set('inertia.ssr.enabled', true);

    $url = (string) config('inertia.ssr.url');

    try {
        $healthy = Http::timeout(2)->get($url.'/health')->successful();
    } catch (Throwable) {
        $healthy = false;
    }

    if (! $healthy) {
        test()->markTestSkipped('SSR демонът не върви — пусни `php artisan inertia:start-ssr`.');
    }
});

/**
 * Само това, което SSR е нарисувал в <body>. JSON копието на страницата в
 * data-page и резервата в <noscript> носят същия текст и линкове, затова
 * проверка в целия HTML минава и при счупен SSR. Така се чупи с Vue 3.5.44+
 * и Inertia 2.x: в #app остава само „[object Promise]“, затова vue е
 * заключен на 3.5.43 в package.json.
 */
function ssrRenderedBody(string $html): string
{
    $body = Str::between($html, '<body', '</body>');
    $body = (string) preg_replace('/\sdata-page="[^"]*"/', '', $body);

    return (string) preg_replace('#<noscript>.*?</noscript>#s', '', $body);
}

it('рендерира текста на статията в първоначалния HTML', function () {
    $item = TeamNewsItem::factory()->create([
        'status' => NewsStatus::AutoPublished->value,
        'title_bg' => 'Норис спечели квалификацията в Унгария',
        'summary_bg' => 'Ландо Норис записа пол позиция.',
        'full_article_bg' => "Първи параграф с фактите.\n\nВтори параграф.",
        'our_analysis_bg' => 'Нашият анализ на случилото се.',
        'key_facts' => ['Пол позиция номер шест'],
        'classification' => 'race',
        'published_at' => now()->subHour(),
    ]);

    $html = $this->get("/news/{$item->slug}")->assertOk()->getContent();
    $rendered = ssrRenderedBody($html);

    expect($html)->not->toContain('[object Promise]')
        ->and($rendered)->toContain('Първи параграф с фактите')
        ->and($rendered)->toContain('Нашият анализ на случилото се')
        ->and($rendered)->toContain('Пол позиция номер шест')
        // Заглавието трябва да е в нарисуваната страница, не само в мета таговете.
        ->and($rendered)->toContain('Норис спечели квалификацията в Унгария');
});

it('рендерира навигацията — hasRoute() работи и в Node', function () {
    $html = $this->get('/')->assertOk()->getContent();
    $rendered = ssrRenderedBody($html);

    // Ако globalThis.route липсва в ssr.js, hasRoute() връща false за всичко
    // и целият навигационен блок изчезва от SSR HTML-а. Линковете в
    // <noscript> не се броят: те са там и без SSR.
    expect($html)->not->toContain('[object Promise]')
        ->and($rendered)->toContain('href="'.route('news.index').'"')
        ->and($rendered)->toContain('href="'.route('calendar').'"')
        ->and($rendered)->toContain('href="'.route('standings').'"');
});

it('рендерира линкове към отделните статии в списъка', function () {
    TeamNewsItem::factory()->count(3)->create([
        'status' => NewsStatus::AutoPublished->value,
        'title_bg' => 'Новина за теста',
        'summary_bg' => 'Резюме.',
        'classification' => 'race',
        'published_at' => now()->subHour(),
    ]);

    $html = $this->get('/news')->assertOk()->getContent();
    $rendered = ssrRenderedBody($html);

    $slugs = TeamNewsItem::query()->pluck('slug');

    expect($html)->not->toContain('[object Promise]');

    // Вътрешните линкове са crawlable само ако са в първоначалния HTML.
    foreach ($slugs as $slug) {
        expect($rendered)->toContain("/news/{$slug}");
    }
});

it('запазва сървърните мета тагове при включен SSR', function () {
    $item = TeamNewsItem::factory()->create([
        'status' => NewsStatus::AutoPublished->value,
        'title_bg' => 'Заглавие за мета проверка',
        'summary_bg' => 'Резюме за мета проверка.',
        'classification' => 'race',
        'published_at' => now()->subHour(),
    ]);

    $html = $this->get("/news/{$item->slug}")->assertOk()->getContent();

    // SSR добавя head тагове през @inertiaHead — не бива да дублира
    // или да изтрие сървърните og тагове от app.blade.php.
    expect(substr_count($html, 'property="og:title"'))->toBe(1)
        ->and($html)->toContain('property="og:title" content="Заглавие за мета проверка"')
        ->and(substr_count($html, '<title'))->toBe(1);
});

it('рисува публичните страници изцяло на сървъра', function (string $uri) {
    config(['features.game' => true]);

    $html = $this->get($uri)->assertOk()->getContent();
    $text = trim((string) preg_replace('/\s+/u', ' ', strip_tags(ssrRenderedBody($html))));

    expect($html)->not->toContain('[object Promise]')
        ->and(mb_strlen($text))->toBeGreaterThan(200);
})->with(['/', '/game', '/calendar', '/standings', '/leaderboard', '/news']);
