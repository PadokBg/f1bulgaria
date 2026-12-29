<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Services\Game\GameAccess;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Closes the game's endpoints while the game is announced (GameAccess): 404
 * for everybody but an admin. The two addresses a person can land on do not
 * end there: /game shows the announcement (ShowGameAnnouncement) and the
 * sign-in detour /game/save-lap leads to it.
 *
 * It runs before the auth middleware (priority list in bootstrap/app.php): a
 * guest must not be sent to sign in for something that is closed. When the
 * game is open or simply off it does nothing and `feature:game` decides.
 */
class LockAnnouncedGame
{
    public function __construct(private readonly GameAccess $access) {}

    public function handle(Request $request, Closure $next): Response
    {
        if (! $this->access->isAnnounced() || $this->access->isOpenTo($request->user()) || $request->routeIs('game')) {
            return $next($request);
        }

        if ($request->routeIs('game.save-lap')) {
            return redirect()->route('game');
        }

        abort(404);
    }
}
