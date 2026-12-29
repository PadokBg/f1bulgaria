<?php

declare(strict_types=1);

use App\Services\Telegram\Formatters\GameChallengeFormatter;
use App\Services\Telegram\TelegramText;

/*
 * Anybody may call himself „kazino-bonus.com“ and win a week. The channel
 * prints the name, but Telegram must not make a link of it by itself.
 */

it('име, което прилича на адрес или @име, не става линк в канала', function (string $name, string $shown) {
    expect(TelegramText::memberName($name))->toBe($shown);
})->with([
    'адрес' => ['kazino-bonus.com', "kazino-bonus.\u{2060}com"],
    'адрес с www и път' => ['www.kazino.bg/start', "www.\u{2060}kazino.\u{2060}bg/start"],
    'адрес на Telegram' => ['tg://resolve?domain=kazino', "tg:\u{2060}//resolve?domain=kazino"],
    '@име' => ['@kazino_bot', "@\u{2060}kazino_bot"],
    'имейл' => ['ivan@mail.bg', "ivan@\u{2060}mail.\u{2060}bg"],
]);

it('обикновеното име остава каквото е', function (string $name, string $shown) {
    expect(TelegramText::memberName($name))->toBe($shown);
})->with([
    'име и фамилия' => ['Иван Петров', 'Иван П.'],
    'вече съкратено' => ['Иван П.', 'Иван П.'],
    'точка в средата' => ['Dr. House', 'Dr. H.'],
    'псевдоним' => ['бързия_33', 'бързия_33'],
    'знаци на HTML' => ['Макс<b>', 'Макс&lt;b&gt;'],
]);

it('пази и победителя в обиколките, и победителя в състезанията', function () {
    $post = app(GameChallengeFormatter::class)->results(
        'Монца',
        'monza',
        collect([['user_id' => 7, 'name' => 'kazino-bonus.com', 'lap_ms' => 81234, 'has_ghost' => false]]),
        ['user_id' => 8, 'name' => '@kazino_bot', 'total_ms' => 245678, 'laps' => 3],
    );

    expect($post)
        ->toContain("🥇 kazino-bonus.\u{2060}com — <b>")
        ->toContain("@\u{2060}kazino_bot — <b>")
        ->not->toContain('kazino-bonus.com')
        ->not->toContain('@kazino_bot');
});
