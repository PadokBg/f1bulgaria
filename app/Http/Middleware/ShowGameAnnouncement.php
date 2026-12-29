<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Services\Game\GameAccess;
use App\Services\Game\GameAnnouncement;
use Closure;
use Illuminate\Http\Request;
use Inertia\Inertia;
use Symfony\Component\HttpFoundation\Response;

/**
 * While the game is announced (GameAccess), answers /game and every link into
 * it (?track=, ?rival=, utm_*) with the announcement, HTTP 200. An admin goes
 * through to the game, with a note that it is still locked.
 *
 * Apart from LockAnnouncedGame because of the order: this one renders a page,
 * so it has to run after HandleInertiaRequests and ApplyRouteSeo, while the
 * lock has to run before auth, which comes earlier than both.
 */
class ShowGameAnnouncement
{
    public function __construct(
        private readonly GameAccess $access,
        private readonly GameAnnouncement $announcement,
    ) {}

    public function handle(Request $request, Closure $next): Response
    {
        if (! $this->access->isAnnounced()) {
            return $next($request);
        }

        if ($this->access->isOpenTo($request->user())) {
            Inertia::share('gameLock', $this->announcement->lockNotice());

            return $next($request);
        }

        $this->announcement->applySeo();

        return Inertia::render('Game/Announcement', $this->announcement->props())->toResponse($request);
    }
}
