<?php

declare(strict_types=1);

/*
|--------------------------------------------------------------------------
| Short Bulgarian names of the game's tracks
|--------------------------------------------------------------------------
|
| Key = the track slug in config/game.php (== races.jolpica_id). Value = the
| short name people say out loud: „Карай Баку", „Следващата е Сингапур". The
| catalogue in public/game-tracks/index.json keeps the official Latin names
| („Baku City Circuit") and stays the fallback (see GameWeekPromo::trackName).
|
*/

return [
    'monza' => 'Монца',
    'spa' => 'Спа',
    'silverstone' => 'Силвърстоун',
    'monaco' => 'Монако',
    'suzuka' => 'Сузука',
    'red_bull_ring' => 'Ред Бул Ринг',
    'zandvoort' => 'Зандворт',
    'interlagos' => 'Интерлагос',
    'bahrain' => 'Бахрейн',
    'jeddah' => 'Джеда',
    'albert_park' => 'Мелбърн',
    'shanghai' => 'Шанхай',
    'miami' => 'Маями',
    'imola' => 'Имола',
    'catalunya' => 'Барселона',
    'villeneuve' => 'Монреал',
    'hungaroring' => 'Хунгароринг',
    'baku' => 'Баку',
    'marina_bay' => 'Сингапур',
    'americas' => 'Остин',
    'rodriguez' => 'Мексико',
    'vegas' => 'Лас Вегас',
    'losail' => 'Лусаил',
    'yas_marina' => 'Абу Даби',
];
