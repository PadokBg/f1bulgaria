<?php

declare(strict_types=1);

namespace App\Services\Game;

use App\Models\User;
use Carbon\CarbonImmutable;
use Carbon\Exceptions\InvalidFormatException;
use Illuminate\Support\Facades\Auth;

/**
 * Who gets into the game right now. Three states, two .env values:
 *
 *   open       FEATURE_GAME=true: everybody. FEATURE_GAME_OPENS_AT is ignored.
 *   announced  FEATURE_GAME=false with a valid FEATURE_GAME_OPENS_AT: admins
 *              get the whole game, everybody else the announcement page.
 *   off        FEATURE_GAME=false and no (or an unreadable) moment: 404 for
 *              everybody, admins included.
 *
 * The moment only feeds the countdown. It never opens the game by itself:
 * the owner does, with FEATURE_GAME=true.
 */
class GameAccess
{
    public const TIMEZONE = 'Europe/Sofia';

    /** The flag itself: the game is open to everybody. */
    public function isOpen(): bool
    {
        return (bool) config('features.game');
    }

    /** Closed for players, with a page that says when it opens. */
    public function isAnnounced(): bool
    {
        return ! $this->isOpen() && $this->opensAt() !== null;
    }

    /** /game answers with a page (the game or the announcement), so a link to it leads somewhere. */
    public function hasPage(): bool
    {
        return $this->isOpen() || $this->isAnnounced();
    }

    public function isOpenTo(?User $user): bool
    {
        if ($this->isOpen()) {
            return true;
        }

        return $user !== null
            && $user->is_admin
            && $user->banned_at === null
            && $this->isAnnounced();
    }

    /** The same for whoever sends this request; in commands and jobs nobody does. */
    public function isOpenToViewer(): bool
    {
        $user = Auth::user();

        return $this->isOpenTo($user instanceof User ? $user : null);
    }

    /**
     * The announced moment in UTC. The value is read as Sofia time unless it
     * carries an offset of its own. Only a full date with a time counts: what
     * Carbon would guess from „monday" would move with every request. A date
     * or an hour that does not exist counts as unreadable too.
     */
    public function opensAt(): ?CarbonImmutable
    {
        $value = config('features.game_opens_at');

        if (! is_string($value) || preg_match('/^\s*\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/', $value) !== 1) {
            return null;
        }

        $value = trim($value);

        try {
            $moment = CarbonImmutable::parse($value, self::TIMEZONE);
        } catch (InvalidFormatException) {
            return null;
        }

        // 30 February would quietly become 2 March, and the page would count to it.
        return $moment->format('Y-m-d H:i') === str_replace('T', ' ', substr($value, 0, 16)) ? $moment->utc() : null;
    }

    /**
     * Part of every cache key whose value counts laps or races. While the
     * game is announced the boards include the admins' locked laps; without
     * this the lists built then would be served to everybody for the first
     * minutes after the opening.
     */
    public function cacheSuffix(): string
    {
        return $this->isAnnounced() ? '.locked' : '';
    }
}
