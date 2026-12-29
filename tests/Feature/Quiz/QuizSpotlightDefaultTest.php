<?php

declare(strict_types=1);

/*
 * config/quiz.php shipped '2026-W40,2026-W41' as the fallback for
 * QUIZ_GAME_SPOTLIGHT_WEEKS; by the time the game deployed those weeks were
 * past, so the Monday mail never pinned the game. The fallback is empty now
 * and the weeks are set on the server after the deploy.
 *
 * The config file is read with the variable removed from every place env()
 * looks, so a local .env or the server environment cannot hide a stale
 * fallback from this test.
 */

it('ships the quiz config without pinned game spotlight weeks', function () {
    $key = 'QUIZ_GAME_SPOTLIGHT_WEEKS';
    $saved = ['server' => $_SERVER[$key] ?? null, 'env' => $_ENV[$key] ?? null, 'getenv' => getenv($key)];

    unset($_SERVER[$key], $_ENV[$key]);
    putenv($key);

    try {
        $config = require config_path('quiz.php');
    } finally {
        if ($saved['server'] !== null) {
            $_SERVER[$key] = $saved['server'];
        }
        if ($saved['env'] !== null) {
            $_ENV[$key] = $saved['env'];
        }
        if ($saved['getenv'] !== false) {
            putenv("{$key}={$saved['getenv']}");
        }
    }

    expect($config['game_spotlight_weeks'])->toBe('');
});
