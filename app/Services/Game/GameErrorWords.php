<?php

declare(strict_types=1);

namespace App\Services\Game;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * What a player reads when a lap or a race is refused. The game page shows the
 * answer's `message` as it is, and the framework's own words are English
 * („CSRF token mismatch.") or empty (a plain 404, and then the player sees
 * nothing at all). Pages that stay open over a release still run the old code,
 * so the words have to come from here.
 */
final class GameErrorWords
{
    private const OLD_GAME = 'Играта е обновена и това време е от старата ѝ версия. Презареди страницата и карай пак.';

    private const BY_STATUS = [
        401 => 'Вече не си вписан и времето не се записа. Влез отново и карай пак.',
        403 => 'Профилът ти е блокиран и времето не се записа.',
        404 => 'Играта е затворена в момента и времето не се записа. Презареди страницата.',
        419 => 'Страницата стои отворена твърде дълго и времето не се записа. Презареди я и карай пак.',
        429 => 'Твърде много времена наведнъж. Изчакай малко и карай пак.',
    ];

    private const OUR_FAULT = 'При нас нещо се обърка и времето не се записа. Опитай пак след малко.';

    public static function apply(Response $response, Request $request): Response
    {
        if (! $response instanceof JsonResponse || ! $request->is('game/lap', 'game/race')) {
            return $response;
        }

        $data = (array) $response->getData(true);
        $message = self::BY_STATUS[$response->getStatusCode()] ?? null;

        if ($response->getStatusCode() === 422 && isset($data['errors']) && array_intersect_key((array) $data['errors'], ['sim_version' => 1, 'race_version' => 1]) !== []) {
            $message = self::OLD_GAME;
        } elseif ($response->isServerError() && ! config('app.debug')) {
            $message = self::OUR_FAULT;
        }

        return $message === null ? $response : $response->setData(['message' => $message] + $data);
    }
}
