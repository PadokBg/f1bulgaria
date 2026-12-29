<?php

declare(strict_types=1);

/*
|--------------------------------------------------------------------------
| Bulgarian names of the places on the calendar
|--------------------------------------------------------------------------
|
| Read by RaceNameLocalizer::place(). Without an entry the original stays.
|
| circuits: only the ones the game does not have, the others come from
|           config/game-track-names-bg.php. Key = races.jolpica_id.
| countries: key = races.country, in both spellings the database holds
|            („USA“ and „United States“).
|
*/

return [
    'circuits' => [
        'madring' => 'Мадрид',
        'sepang' => 'Сепанг',
    ],

    'countries' => [
        'Argentina' => 'Аржентина',
        'Australia' => 'Австралия',
        'Austria' => 'Австрия',
        'Azerbaijan' => 'Азербайджан',
        'Bahrain' => 'Бахрейн',
        'Belgium' => 'Белгия',
        'Brazil' => 'Бразилия',
        'Canada' => 'Канада',
        'China' => 'Китай',
        'France' => 'Франция',
        'Germany' => 'Германия',
        'Hungary' => 'Унгария',
        'India' => 'Индия',
        'Italy' => 'Италия',
        'Japan' => 'Япония',
        'Korea' => 'Южна Корея',
        'Malaysia' => 'Малайзия',
        'Mexico' => 'Мексико',
        'Monaco' => 'Монако',
        'Morocco' => 'Мароко',
        'Netherlands' => 'Нидерландия',
        'Portugal' => 'Португалия',
        'Qatar' => 'Катар',
        'Russia' => 'Русия',
        'Saudi Arabia' => 'Саудитска Арабия',
        'Singapore' => 'Сингапур',
        'South Africa' => 'Южна Африка',
        'Spain' => 'Испания',
        'Sweden' => 'Швеция',
        'Switzerland' => 'Швейцария',
        'Turkey' => 'Турция',
        'UAE' => 'ОАЕ',
        'United Arab Emirates' => 'ОАЕ',
        'UK' => 'Великобритания',
        'United Kingdom' => 'Великобритания',
        'USA' => 'САЩ',
        'United States' => 'САЩ',
    ],
];
