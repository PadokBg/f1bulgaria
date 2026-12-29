<?php

declare(strict_types=1);

use App\Support\PublicName;

it('shortens a full name to the first name and the initial of the last one', function (string $name, string $expected) {
    expect(PublicName::short($name))->toBe($expected);
})->with([
    'cyrillic' => ['Иван Петров', 'Иван П.'],
    'latin' => ['Lewis Hamilton', 'Lewis H.'],
    'hyphenated surname' => ['Мария Иванова-Стоянова', 'Мария И.'],
    'hyphenated first name' => ['Анна-Мария Петрова', 'Анна-Мария П.'],
    'middle name is not leaked' => ['Иван Петров Георгиев', 'Иван Г.'],
    'lower-case surname' => ['иван петров', 'иван П.'],
    'extra whitespace' => ["  Иван \t  Петров  ", 'Иван П.'],
    'surname starting with a bracket' => ['Иван (Ванката)', 'Иван В.'],
]);

it('leaves a single-word name or nickname unchanged', function (string $name) {
    expect(PublicName::short($name))->toBe(trim($name));
})->with(['Шумахера', 'Админ', ' Ветерана ']);

it('drops a last token without letters instead of printing a digit', function () {
    expect(PublicName::short('Max 33'))->toBe('Max')
        ->and(PublicName::short('Иван 7'))->toBe('Иван');
});

it('returns an empty string for an empty name', function () {
    expect(PublicName::short(''))->toBe('')
        ->and(PublicName::short('   '))->toBe('')
        ->and(PublicName::short(null))->toBe('');
});

it('is idempotent, so two layers can both apply it', function () {
    $once = PublicName::short('Иван Петров');

    expect(PublicName::short($once))->toBe($once)
        ->and(PublicName::short(PublicName::short('Мария Иванова-Стоянова')))->toBe('Мария И.');
});
