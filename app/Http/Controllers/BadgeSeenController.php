<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Http\Requests\MarkBadgesSeenRequest;
use App\Models\Badge;
use App\Services\Badges\BadgeService;
use App\Services\Game\GameAccess;
use Illuminate\Database\Query\Builder;
use Illuminate\Http\RedirectResponse;
use Illuminate\Support\Facades\DB;

/**
 * Маркира значките на влезлия като видени — вика се, когато затвори
 * поздравителния тост (или отвори профила си от него). Only the ones the
 * notice showed, when the page names them (MarkBadgesSeenRequest).
 *
 * Значките на играта, които тостът е премълчал, защото играта още е затворена
 * за него (HandleInertiaRequests), остават невидени и идват с отварянето.
 */
class BadgeSeenController extends Controller
{
    public function __invoke(MarkBadgesSeenRequest $request, GameAccess $gameAccess): RedirectResponse
    {
        $shown = $request->slugs();

        $hidden = $gameAccess->isOpenToViewer()
            ? []
            : Badge::query()->pluck('slug', 'id')
                ->filter(fn (string $slug): bool => BadgeService::isGameBadge($slug))
                ->keys()
                ->all();

        DB::table('badge_user')
            ->where('user_id', $request->user()->id)
            ->whereNull('seen_at')
            ->whereNotIn('badge_id', $hidden)
            ->when($shown !== null, fn (Builder $query): Builder => $query
                ->whereIn('badge_id', Badge::query()->select('id')->whereIn('slug', $shown)))
            ->update(['seen_at' => now()]);

        return back();
    }
}
