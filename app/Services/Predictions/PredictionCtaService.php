<?php

declare(strict_types=1);

namespace App\Services\Predictions;

use App\Models\Race;
use App\Models\User;
use App\Services\Hero\NextRaceResolver;
use Carbon\CarbonImmutable;

/**
 * The invitation to predict the coming round. The home banner and the game
 * (W5.11) share it, so both stay quiet at the same moments.
 *
 * It stays quiet when there is no round, when the round is locked (a link to
 * a form that no longer accepts is worse than nothing) and when the player
 * has already predicted it (a reminder of something already done teaches
 * people to ignore it). A guest is invited too, but to register: the form
 * needs an account, so a link to it would only bounce to the login page.
 *
 * Predictions stay open until the lock (PredictionLockService has no opening
 * time), so "no round" means no upcoming race in the calendar: in the
 * off-season, until the next season is synced.
 *
 * Per user and never cached: a prediction made a second ago must silence it.
 */
class PredictionCtaService
{
    public function __construct(
        private readonly NextRaceResolver $nextRace,
        private readonly PredictionLockService $locks,
    ) {}

    /**
     * The invitation for the round the home hero follows.
     *
     * @return array{race: Race, url: string, lockAt: CarbonImmutable|null, guest: bool}|null
     */
    public function next(?User $user): ?array
    {
        return $this->forRace($this->nextRace->resolve()->race, $user);
    }

    /**
     * The invitation for a round the caller already holds (the home page has
     * resolved the hero before it asks).
     *
     * @return array{race: Race, url: string, lockAt: CarbonImmutable|null, guest: bool}|null
     */
    public function forRace(?Race $race, ?User $user): ?array
    {
        if ($race === null || $this->locks->isLocked($race)) {
            return null;
        }

        if ($user !== null && $user->predictions()->where('race_id', $race->id)->exists()) {
            return null;
        }

        return [
            'race' => $race,
            'url' => $user !== null ? route('races.show', $race) : route('register'),
            'lockAt' => $this->locks->lockDeadline($race),
            'guest' => $user === null,
        ];
    }
}
