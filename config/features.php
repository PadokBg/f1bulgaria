<?php

declare(strict_types=1);

/*
|--------------------------------------------------------------------------
| Feature flags (V1 launch scope)
|--------------------------------------------------------------------------
|
| V1 показва: пилоти, отбори, календар, новини, класиране, прогнози,
| терминология, Цолов. Останалите модули са завършени, но скрити за V2+ — кодът
| остава, само се изключва. Включи отново чрез .env (напр. FEATURE_F2=true)
| без code change. Изключена функция → навигацията я крие и рутът връща 404.
|
*/

return [
    'compare' => env('FEATURE_COMPARE', false),
    'rivalries' => env('FEATURE_RIVALRIES', false),
    'circuits' => env('FEATURE_CIRCUITS', false),
    'tsolov' => env('FEATURE_TSOLOV', false), // V1 — включва се през .env (FEATURE_TSOLOV=true)
    'history' => env('FEATURE_HISTORY', false),
    'f2' => env('FEATURE_F2', false),
    'live_timing' => env('FEATURE_LIVE_TIMING', false),

    // „Падок на живо" — прогнозите се точкуват в реално време по текущите
    // позиции от OpenF1, докато състезанието тече. Отделен флаг от
    // live_timing: това е само панелът с прогнозите, без живо класиране на
    // пилотите. Виж App\Services\Predictions\LivePredictionService.
    'live_predictions' => env('FEATURE_LIVE_PREDICTIONS', false),

    // Писмото след кръга до подалите прогноза (f1:race-result-mail).
    // ИЗКЛЮЧЕНО по подразбиране нарочно. Политиката вече изброява писмото
    // (20.09.2026); флагът пази от първата версия, която пращаше стари кръгове
    // назад по календара — включи го след деплой на поправката (само
    // последното състезание, до 72 ч). Командата отказва да прати при
    // изключен флаг, а `--dry-run` работи и без него.
    'race_result_mail' => env('FEATURE_RACE_RESULT_MAIL', false),
    'this_day' => env('FEATURE_THIS_DAY', false),
    'quiz' => env('FEATURE_QUIZ', false),

    // Cast here, once for everybody who reads it: a word like „off“ or „no“ is
    // a non-empty string and would open the locked game to all.
    'game' => filter_var(env('FEATURE_GAME', false), FILTER_VALIDATE_BOOLEAN),

    // „Заключена, но обявена“: при FEATURE_GAME=false и момент тук
    // (2027-01-11T10:30, софийско време) в играта влизат само админите, а на
    // /game всички други виждат страница с обратно броене. Моментът не отваря
    // нищо сам — отваря FEATURE_GAME=true. Празно → изключената игра е 404,
    // както всяка друга функция. Виж App\Services\Game\GameAccess.
    'game_opens_at' => env('FEATURE_GAME_OPENS_AT'),

    // Камерата от кокпита в играта (с живия волан). Изключена → виждат я само
    // админите, за да се пробва на прод; включена → всички.
    'game_cockpit' => env('FEATURE_GAME_COCKPIT', false),

    // The game's new graphics (ultra wave: asphalt maps, the road's motion
    // filter, flicker-safe foliage, rival back faces). Off → admins only (a
    // week's soak on production, then phone telemetry); on → everyone. Off
    // keeps phones rendering exactly as before.
    'game_visuals_v2' => env('FEATURE_GAME_VISUALS_V2', false),

    // „Данни“ (/danni) — рекапът след всяко състезание от OpenF1, със
    // собствени графики. Виж App\Services\RaceData.
    'data_recap' => env('FEATURE_DATA_RECAP', false),

    // „Инженерство“ (/inzhenerstvo) — обяснителната рубрика за техниката.
    // Съдържанието е в config/engineering-content.php.
    'engineering' => env('FEATURE_ENGINEERING', false),

    // Оперативният MCP сървър (/mcp/ops) за админа — виж config/ops.php.
    // Изключен → рутът връща 404, както скрития /admin.
    'mcp_ops' => env('FEATURE_MCP_OPS', false),
];
