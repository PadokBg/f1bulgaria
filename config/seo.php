<?php

declare(strict_types=1);

/**
 * SEO метаданни за статичните публични страници, по име на рут.
 *
 * Живеят тук (а не във Vue `<Head>`), защото се рендерират сървърно —
 * социалните скрейпъри и не-JS ботовете четат само първоначалния HTML.
 * Динамичните страници (новина, пилот, отбор, състезание) се задават в
 * контролерите чрез App\Support\Seo.
 *
 * `title` е БЕЗ брандовия суфикс — Seo::resolvedTitle() го добавя.
 *
 * Optional keys (applied by ApplyRouteSeo): `social_title` for an og:title
 * that must differ from <title>, `image` => [path under public/, width,
 * height, alt] for a page-specific share card, and `track_preview` for the
 * game's per-track link previews (see 'game').
 */
return [

    'home' => [
        'title' => null, // ползва дефолтното брандово заглавие
        'description' => 'Формула 1 на български: новини, календар на състезанията, класиране на пилоти и конструктори, статистика и профили. Независима общност на българските фенове на Формула 1.',
    ],

    'calendar' => [
        'title' => 'Календар на Формула 1',
        'description' => 'Календар на Формула 1 — всички състезания за сезона с дати, писти и часове в българско време.',
    ],

    'standings' => [
        'title' => 'Класиране във Формула 1',
        'description' => 'Класиране във Формула 1 — пилоти и конструктори по сезони, точки, победи и подиуми.',
    ],

    'standings.year' => [
        'title' => 'Класиране във Формула 1',
        'description' => 'Класиране във Формула 1 по сезони — пилоти и конструктори, точки, победи и подиуми.',
    ],

    'leaderboard' => [
        'title' => 'Класиране на прогнозите',
        'description' => 'Класиране на играта с прогнози — познай резултатите от Формула 1 и събирай точки.',
    ],

    'teams.index' => [
        'title' => 'Отбори във Формула 1',
        'description' => 'Всички отбори (конструктори) от Формула 1 — статистика, пилоти, титли и история. Българският справочник за отборите във Формула 1.',
    ],

    'drivers.index' => [
        'title' => 'Пилоти във Формула 1',
        'description' => 'Всички пилоти от Формула 1 — профили, статистика, победи, подиуми и класиране. Български справочник за пилотите във Формула 1.',
    ],

    'terminology' => [
        'title' => 'Терминология във Формула 1',
        'description' => 'Речник на термините във Формула 1 на български — обяснения на основните понятия от спорта.',
    ],

    // --- V2 модули (зад feature флагове) ---

    'circuits.index' => [
        'title' => 'Писти във Формула 1',
        'description' => 'Всички писти от календара на Формула 1 — очертания, рекорди на обиколката и статистика.',
    ],

    'compare.index' => [
        'title' => 'Сравнение на пилоти',
        'description' => 'Сравни двама пилоти от Формула 1 глава до глава — победи, подиуми, точки и квалификации.',
    ],

    'rivalries.index' => [
        'title' => 'Съперничества във Формула 1',
        'description' => 'Големите дуели във Формула 1 — статистика и история на съперничествата между пилоти.',
    ],

    'tsolov' => [
        'title' => 'Никола Цолов',
        'description' => 'Никола Цолов — българският пилот по пътя към Формула 1. Профил, резултати и новини.',
    ],

    'history' => [
        'title' => 'Историята на Формула 1',
        'description' => 'История на Формула 1 на български — епохи, шампиони и повратните моменти на спорта.',
    ],

    'history.world' => [
        'title' => 'Световна история на Формула 1',
        'description' => 'Световната история на Формула 1 — шампиони, отбори и ключови сезони от 1950 г. насам.',
    ],

    'history.bulgaria' => [
        'title' => 'Формула 1 в България',
        'description' => 'Историята на Формула 1 в България — български пилоти, опити за Гран при и развитието на моторния спорт.',
    ],

    'f2' => [
        'title' => 'Формула 2',
        'description' => 'Формула 2 на български — класиране, календар, пилоти и отбори от подготвителния шампионат на Формула 1.',
    ],

    'f2.drivers.index' => [
        'title' => 'Пилоти във Формула 2',
        'description' => 'Всички пилоти от Формула 2 — профили, точки и класиране.',
    ],

    'f2.teams.index' => [
        'title' => 'Отбори във Формула 2',
        'description' => 'Всички отбори от Формула 2 — състави, точки и класиране.',
    ],

    'live' => [
        'title' => 'На живо',
        'description' => 'Live тайминг от сесиите на Формула 1 — позиции и обиколки в реално време.',
    ],

    'engineering.index' => [
        'title' => 'Инженерството зад Формула 1',
        'description' => 'Как работи болидът от Формула 1, обяснено на български: активна аеродинамика, силова установка, гуми, спирачки, под и стратегия.',
    ],

    'racedata.index' => [
        'title' => 'Данните от състезанията',
        'description' => 'Какво казват данните след всяко състезание от Формула 1 — стратегии по гуми, темпо по обиколки, спечелени позиции и шампионатът. На български.',
    ],

    'quiz' => [
        'title' => 'Куизът на Падок',
        'description' => 'Куизът на Падок — провери знанията си за Формула 1 с бързи въпроси за пилоти, отбори, писти и историята на спорта.',
    ],

    // Резултатът се рендерира от POST рута (quiz.score) — без този запис
    // заглавието на таба се връща към дефолтното точно на екрана за споделяне.
    'quiz.score' => [
        'title' => 'Куизът на Падок',
        'description' => 'Куизът на Падок — провери знанията си за Формула 1 с бързи въпроси за пилоти, отбори, писти и историята на спорта.',
    ],

    // The search title names the sport, because that is what people type.
    // The share title does not: a feed card, or an ad that inherits
    // og:title, must never pair the product with the series' mark. In
    // user-facing copy the game is just „Игра" (owner decision, 23.09.2026).
    'game' => [
        'title' => 'Онлайн игра с пистите от Формула 1',
        'social_title' => 'Игра: карай истинските писти в браузъра',
        'description' => 'Карай пистите от Формула 1, построени по карта с истинските завои: обиколка срещу часовника, състезание срещу 5 съперници, класация. Безплатно, без инсталация.',
        // Built by scripts/game/build-share-image.mjs --car around a frame of
        // the game: our own „Падок P26" and nothing third-party on it.
        'image' => [
            'path' => 'images/og-game.png',
            'width' => 1200,
            'height' => 630,
            'alt' => 'Болидът на Падок на писта от играта, с надпис „Карай истинските писти“',
        ],
        // A link to one track (/game?track=monza) previews that track: its own
        // card (build-share-image.mjs --tracks; a missing file keeps the card
        // above) and its Bulgarian name from config/game-track-names-bg.php in
        // the share title. A duel link (&rival=<id>) also names the rival and
        // their best counted lap there. The search title and the canonical
        // stay the page's. Never "F1" here either: these are share titles.
        'track_preview' => [
            'image' => [
                'path' => 'images/og-game/:slug.png',
                'width' => 1200,
                'height' => 630,
                'alt' => 'Очертанието на пистата върху тъмен фон, с името ѝ и логото на Падок',
            ],
            'social_title' => 'Карай :name в браузъра',
            'rival_description' => ':player кара :name за :time в играта на Падок. Можеш ли по-бързо? Безплатно, в браузъра, без инсталация.',
        ],
    ],

    // --- Страници зад вход (robots.txt ги забранява, но заглавието е за таба) ---

    'predictions.index' => ['title' => 'Моите прогнози', 'description' => null],
    'profile.edit' => ['title' => 'Профил', 'description' => null],
    'rivalries.create' => ['title' => 'Създай дуел', 'description' => null],
    'login' => ['title' => 'Вход', 'description' => null],
    'register' => ['title' => 'Регистрация', 'description' => null],
    'password.request' => ['title' => 'Забравена парола', 'description' => null],
    'password.reset' => ['title' => 'Нова парола', 'description' => null],
    'password.confirm' => ['title' => 'Потвърждение на парола', 'description' => null],
    'verification.notice' => ['title' => 'Потвърждение на имейл', 'description' => null],

];
