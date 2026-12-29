<?php

declare(strict_types=1);

/*
 * The rules people meet in the site's forms. The error stands under its own
 * field, so the text does not name the field. A rule that is missing here
 * falls back to the framework's English line.
 */
return [
    'accepted' => 'Трябва да приемеш това.',
    'confirmed' => 'Двете полета не съвпадат.',
    'current_password' => 'Паролата не е вярна.',
    'different' => 'Двата избора трябва да са различни.',
    'email' => 'Това не прилича на имейл адрес.',
    'exists' => 'Избраното не е валидно.',
    'image' => 'Файлът трябва да е изображение.',
    'in' => 'Избраното не е валидно.',
    'integer' => 'Напиши цяло число.',
    'lowercase' => 'Напиши го с малки букви.',
    'max' => [
        'array' => 'Избери най-много :max.',
        'file' => 'Файлът е твърде голям: най-много :max KB.',
        'numeric' => 'Най-много :max.',
        'string' => 'Най-много :max знака.',
    ],
    'min' => [
        'array' => 'Избери поне :min.',
        'file' => 'Файлът е твърде малък: поне :min KB.',
        'numeric' => 'Поне :min.',
        'string' => 'Напиши поне :min знака.',
    ],
    'numeric' => 'Напиши число.',
    'required' => 'Това поле е задължително.',
    'string' => 'Напиши текст.',
    'unique' => 'Това вече е заето.',
    'url' => 'Това не прилича на адрес на страница.',
];
