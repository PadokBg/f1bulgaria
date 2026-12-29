<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Services\Game\GameAccess;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Пуска заявката само ако даден feature flag (config/features.php) е включен.
 * Изключена функция → 404 (сякаш рутът не съществува). Употреба: ->middleware('feature:f2').
 *
 * Играта има и трето състояние: заключена, но обявена. Тогава админът влиза
 * въпреки изключения флаг (виж GameAccess).
 */
class EnsureFeatureEnabled
{
    public function __construct(private readonly GameAccess $gameAccess) {}

    public function handle(Request $request, Closure $next, string $feature): Response
    {
        $enabled = $feature === 'game'
            ? $this->gameAccess->isOpenTo($request->user())
            : (bool) config("features.{$feature}", false);

        abort_unless($enabled, 404);

        return $next($request);
    }
}
