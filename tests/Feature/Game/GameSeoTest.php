<?php

declare(strict_types=1);

use App\Models\GameLapRecord;
use App\Models\User;
use App\Support\Seo;
use Inertia\Testing\AssertableInertia as Assert;

/*
 * SEO and the share card for /game. Facebook, Messenger, Viber and Telegram
 * never run JavaScript, so everything here has to be in the first HTML.
 * Kept apart from GamePageTest, which the cockpit work edits.
 */

beforeEach(function () {
    config(['features.game' => true, 'app.url' => 'https://padok.bg']);
});

function gameSeoHead(string $uri = '/game'): string
{
    $html = test()->get($uri)->assertOk()->getContent();

    return substr($html, 0, (int) strpos($html, '</head>'));
}

function gameSeoMeta(string $head, string $attribute, string $name): ?string
{
    $pattern = '/<meta '.$attribute.'="'.preg_quote($name, '/').'" content="([^"]*)"/u';

    return preg_match($pattern, $head, $match) === 1
        ? html_entity_decode($match[1], ENT_QUOTES | ENT_HTML5)
        : null;
}

it('gives /game its own Bulgarian search title with the sport name', function () {
    $head = gameSeoHead();

    expect($head)->toContain('<title>Онлайн игра с пистите от Формула 1 — Падок</title>')
        ->and($head)->not->toContain('<title>'.Seo::DEFAULT_TITLE.'</title>');
});

it('describes the game in Bulgarian, with the sport name, in every description tag', function () {
    $head = gameSeoHead();
    $description = gameSeoMeta($head, 'name', 'description');

    expect($description)->toContain('Формула 1')
        ->and($description)->toContain('построени по карта')
        // The outlines come from a drawn map (bacinger/f1-circuits), not from GPS.
        ->and($description)->not->toContain('GPS')
        ->and($description)->toContain('без инсталация')
        ->and(mb_strlen($description))->toBeLessThanOrEqual(160)
        ->and(gameSeoMeta($head, 'property', 'og:description'))->toBe($description)
        ->and(gameSeoMeta($head, 'name', 'twitter:description'))->toBe($description);
});

it('claims GPS nowhere a visitor or a mail reader sees it', function (string $file) {
    expect(file_get_contents(base_path($file)))->not->toContain('GPS');
})->with([
    'config/seo.php',
    'resources/js/Pages/Circuits/Show.vue',
    'resources/js/Pages/Races/Show.vue',
    'app/Console/Commands/QuizWeeklyAnnounceCommand.php',
    'resources/views/mail/game-announcement.blade.php',
    'scripts/game/build-share-image.mjs',
]);

it('keeps the sport and F1 out of the share title and the site name', function () {
    $head = gameSeoHead();
    $ogTitle = gameSeoMeta($head, 'property', 'og:title');

    expect($ogTitle)->toBe('Игра: карай истинските писти в браузъра')
        ->and(gameSeoMeta($head, 'name', 'twitter:title'))->toBe($ogTitle)
        ->and(gameSeoMeta($head, 'property', 'og:site_name'))->toBe('Падок');

    foreach ([$ogTitle, gameSeoMeta($head, 'property', 'og:site_name')] as $brandText) {
        expect($brandText)->not->toContain('Формула')
            ->and($brandText)->not->toMatch('/F1|Ф1/iu');
    }
});

it('calls the game just „Игра" in its metadata, never by the retired names', function () {
    $head = gameSeoHead();

    expect($head)->not->toContain('Хронометър')
        ->and($head)->not->toContain('Симулатор');
});

it('canonicalises every tracked /game link to the bare page', function () {
    $head = gameSeoHead('/game?track=baku&src=home&utm_source=telegram&utm_medium=social&utm_campaign=baku-2026');

    expect($head)->toContain('<link rel="canonical" href="https://padok.bg/game">')
        ->and($head)->not->toContain('utm_source')
        ->and($head)->not->toContain('name="robots"');
});

/*
 * Facebook and Messenger read the card from og:url, not from the link they
 * were given: while it was /game for every link, no track card was ever seen.
 */
it('gives a link with a card of its own an address of its own to share', function () {
    $rival = User::factory()->create(['name' => 'Иван Петров']);
    GameLapRecord::factory()->for($rival)->create(['track_slug' => 'monza']);
    $address = fn (string $uri): ?string => gameSeoMeta(gameSeoHead($uri), 'property', 'og:url');

    expect($address('/game?track=baku&src=home&utm_source=telegram&utm_campaign=baku-2026'))->toBe('https://padok.bg/game?track=baku')
        ->and($address("/game?utm_source=share&rival={$rival->id}&track=monza"))->toBe("https://padok.bg/game?track=monza&rival={$rival->id}")
        // No lap of his there, so the card names no rival.
        ->and($address("/game?track=spa&rival={$rival->id}"))->toBe('https://padok.bg/game?track=spa')
        ->and($address('/game?track=monza&rival=999999'))->toBe('https://padok.bg/game?track=monza')
        // The card of the bare page.
        ->and($address('/game'))->toBe('https://padok.bg/game')
        ->and($address('/game?track=nowhere'))->toBe('https://padok.bg/game')
        ->and($address("/game?rival={$rival->id}"))->toBe('https://padok.bg/game')
        // And no other page inherits it.
        ->and($address('/calendar?track=monza'))->toBe('https://padok.bg/calendar');
});

it('shows the static share card, with its size, as a large image card', function () {
    $head = gameSeoHead();
    $image = gameSeoMeta($head, 'property', 'og:image');

    expect($image)->toStartWith(asset('images/og-game.png').'?v=')
        ->and(gameSeoMeta($head, 'name', 'twitter:image'))->toBe($image)
        ->and(gameSeoMeta($head, 'property', 'og:image:width'))->toBe('1200')
        ->and(gameSeoMeta($head, 'property', 'og:image:height'))->toBe('630')
        ->and(gameSeoMeta($head, 'name', 'twitter:card'))->toBe('summary_large_image');
});

it('describes the share card in its alt text', function () {
    $head = gameSeoHead();
    $alt = config('seo.game.image.alt');

    expect($alt)->toBeString()->not->toBeEmpty()
        ->and(gameSeoMeta($head, 'property', 'og:image:alt'))->toBe($alt)
        ->and(gameSeoMeta($head, 'name', 'twitter:image:alt'))->toBe($alt);
});

it('versions the card URL by its content, so a regenerated card is re-scraped', function () {
    $image = gameSeoMeta(gameSeoHead(), 'property', 'og:image');
    $version = substr((string) hash_file('xxh3', public_path('images/og-game.png')), 0, 12);

    expect($image)->toEndWith('?v='.$version);
});

it('ships the share card as a light 1200×630 PNG', function () {
    $file = public_path('images/og-game.png');

    expect($file)->toBeFile();

    [$width, $height] = getimagesize($file);

    expect([$width, $height])->toBe([1200, 630])
        ->and(getimagesize($file)['mime'])->toBe('image/png')
        // Telegram and Viber fetch the preview on a phone connection.
        ->and(filesize($file))->toBeLessThan(600 * 1024);
});

it('falls back to the default banner when the card file is missing', function () {
    config()->set('seo.game.image.path', 'images/og-game-missing.png');

    $head = gameSeoHead();

    // An og:image that 404s leaves the card with no picture at all, and
    // Facebook caches that first scrape.
    expect(gameSeoMeta($head, 'property', 'og:image'))->toBe(asset('og-image.jpg'))
        ->and(gameSeoMeta($head, 'property', 'og:image:alt'))->toBe('Игра: карай истинските писти в браузъра');
});

it('does not leak the game card or its share title into the next page', function () {
    gameSeoHead();

    $head = gameSeoHead('/calendar');

    expect(gameSeoMeta($head, 'property', 'og:image'))->toBe(asset('og-image.jpg'))
        ->and(gameSeoMeta($head, 'property', 'og:title'))->toBe('Календар на Формула 1')
        ->and(gameSeoMeta($head, 'property', 'og:image:alt'))->toBe('Календар на Формула 1');
});

it('renders each social tag exactly once', function () {
    $head = gameSeoHead();

    foreach (['property="og:title"', 'property="og:image"', 'name="description"', 'rel="canonical"', 'name="twitter:card"'] as $tag) {
        expect(substr_count($head, $tag))->toBe(1, "{$tag} appears once");
    }
});

it('declares no VideoGame schema', function () {
    expect(gameSeoHead())->not->toContain('VideoGame');
});

it('passes the search title to the client for SPA navigation', function () {
    $this->get('/game')
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->component('Game/Index')
            ->where('seoTitle', 'Онлайн игра с пистите от Формула 1 — Падок')
        );
});

/*
 * Per-track link previews (W4.12): /game?track=monza shows that track's card
 * and „Карай Монца в браузъра"; a duel link (&rival=<id>) names the rival
 * and their best counted lap. The search title and the canonical stay /game.
 */

it('previews a linked track with its own card and its Bulgarian name in the share title', function () {
    $head = gameSeoHead('/game?track=monza');
    $image = gameSeoMeta($head, 'property', 'og:image');
    $version = substr((string) hash_file('xxh3', public_path('images/og-game/monza.png')), 0, 12);

    expect($image)->toBe(asset('images/og-game/monza.png').'?v='.$version)
        ->and(gameSeoMeta($head, 'name', 'twitter:image'))->toBe($image)
        ->and(gameSeoMeta($head, 'property', 'og:image:width'))->toBe('1200')
        ->and(gameSeoMeta($head, 'property', 'og:image:height'))->toBe('630')
        ->and(gameSeoMeta($head, 'property', 'og:image:alt'))->toBe(config('seo.game.track_preview.image.alt'))
        ->and(gameSeoMeta($head, 'property', 'og:title'))->toBe('Карай Монца в браузъра')
        ->and(gameSeoMeta($head, 'name', 'twitter:title'))->toBe('Карай Монца в браузъра')
        ->and($head)->toContain('<title>Онлайн игра с пистите от Формула 1 — Падок</title>')
        ->and($head)->toContain('<link rel="canonical" href="https://padok.bg/game">')
        ->and(gameSeoMeta($head, 'name', 'description'))->toBe(config('seo.game.description'));
});

it('ships a light 1200×630 card and an F1-free share title for every game track', function () {
    $tracks = array_keys(config('game.tracks'));

    expect($tracks)->toHaveCount(24);

    foreach ($tracks as $slug) {
        $file = public_path("images/og-game/{$slug}.png");

        expect($file)->toBeFile($slug);

        $size = getimagesize($file);
        $title = gameSeoMeta(gameSeoHead("/game?track={$slug}"), 'property', 'og:title');

        expect([$size[0], $size[1]])->toBe([1200, 630], $slug)
            ->and($size['mime'])->toBe('image/png', $slug)
            ->and(filesize($file))->toBeLessThanOrEqual(200 * 1024, $slug)
            ->and($title)->toBe('Карай '.config("game-track-names-bg.{$slug}").' в браузъра')
            ->and($title)->not->toMatch('/F1|Ф1|Формула/iu');
    }
});

it('keeps the page tags for a track it does not know', function (string $query) {
    $head = gameSeoHead('/game?'.$query);

    expect(gameSeoMeta($head, 'property', 'og:image'))->toStartWith(asset('images/og-game.png').'?v=')
        ->and(gameSeoMeta($head, 'property', 'og:image:alt'))->toBe(config('seo.game.image.alt'))
        ->and(gameSeoMeta($head, 'property', 'og:title'))->toBe('Игра: карай истинските писти в браузъра')
        ->and(gameSeoMeta($head, 'name', 'description'))->toBe(config('seo.game.description'));
})->with([
    'an unknown slug' => 'track=nowhere',
    'another case' => 'track=MONZA',
    'a file name' => 'track=monza.png',
    'a path' => 'track=..%2F..%2Fog-image',
    'empty' => 'track=',
    'an array' => 'track[]=monza',
]);

it('keeps the page tags for a track without a Bulgarian name, or a name without a track', function () {
    $names = config('game-track-names-bg');
    unset($names['monza']);
    config()->set('game-track-names-bg', [...$names, 'nurburgring' => 'Нюрбургринг']);

    foreach (['monza', 'nurburgring'] as $slug) {
        expect(gameSeoMeta(gameSeoHead("/game?track={$slug}"), 'property', 'og:title'))->toBe('Игра: карай истинските писти в браузъра', $slug);
    }
});

it('keeps the default card but still names the track when its card file is missing', function () {
    config()->set('seo.game.track_preview.image.path', 'images/og-game-missing/:slug.png');

    $head = gameSeoHead('/game?track=monza');

    expect(gameSeoMeta($head, 'property', 'og:image'))->toStartWith(asset('images/og-game.png').'?v=')
        ->and(gameSeoMeta($head, 'property', 'og:image:alt'))->toBe(config('seo.game.image.alt'))
        ->and(gameSeoMeta($head, 'property', 'og:title'))->toBe('Карай Монца в браузъра');
});

it('names the duel rival and their best counted lap on the track', function () {
    $rival = User::factory()->create(['name' => 'Иван Петров']);
    GameLapRecord::factory()->for($rival)->create(['track_slug' => 'monza', 'lap_ms' => 81234]);
    GameLapRecord::factory()->for($rival)->create(['track_slug' => 'monza', 'lap_ms' => 83456]);
    // Faster, but not on the board: rejected by the replay, or from an older simulation.
    GameLapRecord::factory()->for($rival)->create(['track_slug' => 'monza', 'lap_ms' => 70000, 'verify_status' => 'rejected']);
    GameLapRecord::factory()->for($rival)->create(['track_slug' => 'monza', 'lap_ms' => 70001, 'sim_version' => 1]);
    GameLapRecord::factory()->for($rival)->create(['track_slug' => 'spa', 'lap_ms' => 60000]);

    $head = gameSeoHead("/game?track=monza&rival={$rival->id}&utm_source=share&utm_medium=social&utm_campaign=lap");
    $description = 'Иван П. кара Монца за 1:21.234 в играта на Падок. Можеш ли по-бързо? Безплатно, в браузъра, без инсталация.';

    expect(gameSeoMeta($head, 'name', 'description'))->toBe($description)
        ->and(gameSeoMeta($head, 'property', 'og:description'))->toBe($description)
        ->and(gameSeoMeta($head, 'name', 'twitter:description'))->toBe($description)
        ->and($head)->not->toContain('Петров')
        ->and(gameSeoMeta($head, 'property', 'og:title'))->toBe('Карай Монца в браузъра')
        ->and($head)->toContain('<link rel="canonical" href="https://padok.bg/game">');
});

it('names no rival without a counted lap on the track, nor a banned or unknown one', function () {
    $rejected = User::factory()->create(['name' => 'Отхвърлена Обиколка']);
    GameLapRecord::factory()->for($rejected)->create(['track_slug' => 'monza', 'verify_status' => 'rejected']);
    $elsewhere = User::factory()->create(['name' => 'Друга Писта']);
    GameLapRecord::factory()->for($elsewhere)->create(['track_slug' => 'spa']);
    $banned = User::factory()->create(['name' => 'Изгонен Играч', 'banned_at' => now()]);
    GameLapRecord::factory()->for($banned)->create(['track_slug' => 'monza']);
    $counted = User::factory()->create(['name' => 'Иван Петров']);
    GameLapRecord::factory()->for($counted)->create(['track_slug' => 'monza']);

    foreach ([
        "track=monza&rival={$rejected->id}",
        "track=monza&rival={$elsewhere->id}",
        "track=monza&rival={$banned->id}",
        'track=monza&rival=999999',
        'track=monza&rival=abc',
        'track=monza&rival=-3',
        'track=monza&rival=0',
        "track=monza&rival={$counted->id}.5",
        "track=monza&rival[]={$counted->id}",
        "rival={$counted->id}",
        "track=nowhere&rival={$counted->id}",
    ] as $query) {
        expect(gameSeoMeta(gameSeoHead('/game?'.$query), 'name', 'description'))->toBe(config('seo.game.description'), $query);
    }

    expect(gameSeoMeta(gameSeoHead("/game?track=monza&rival={$counted->id}"), 'name', 'description'))->toStartWith('Иван П. кара Монца за ');
});

it('escapes the rival name wherever it is printed, and never reads it as a placeholder', function () {
    $rival = User::factory()->create(['name' => '<script>alert("x")</script> Петров']);
    GameLapRecord::factory()->for($rival)->create(['track_slug' => 'monza', 'lap_ms' => 81234]);
    $placeholder = User::factory()->create(['name' => ':time Петров']);
    GameLapRecord::factory()->for($placeholder)->create(['track_slug' => 'monza', 'lap_ms' => 81234]);

    $html = $this->get("/game?track=monza&rival={$rival->id}")->assertOk()->getContent();

    expect($html)->toContain('<meta name="description" content="&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; П. кара Монца за 1:21.234')
        ->and($html)->toContain('<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; П. кара Монца')
        ->and($html)->not->toContain('<script>alert');

    expect(gameSeoMeta(gameSeoHead("/game?track=monza&rival={$placeholder->id}"), 'name', 'description'))
        ->toStartWith(':time П. кара Монца за 1:21.234 ');
});
