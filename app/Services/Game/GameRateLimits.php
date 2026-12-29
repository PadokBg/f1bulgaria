<?php

declare(strict_types=1);

namespace App\Services\Game;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;

/**
 * The limits of the game's endpoints ('throttle:game-…' in routes/web.php).
 *
 * A guest has only an address, and a mobile operator, a school or a bar puts
 * dozens of people behind one. So a guest counts twice: as a client (address
 * and browser), with a limit that one person never meets, and as a part of the
 * address, with a limit for a crowd. A signed-in player counts by account.
 */
final class GameRateLimits
{
    public static function register(): void
    {
        self::read('game-leaderboard', perClient: 60, perAddress: 300);
        self::read('game-ghost', perClient: 60, perAddress: 240);
        self::read('game-race-ghost', perClient: 60, perAddress: 240);
        self::read('game-lap-preview', perClient: 30, perAddress: 150);
        // The daily cap of GameVisitRecorder counts by address and browser too,
        // so a script that changes its browser name meets only the hour's limit.
        self::read('game-visit', perClient: 30, perAddress: 300, perAddressHour: 2000);
        self::read('game-failure', perClient: 20, perAddress: 100, perAddressHour: 600);

        // One queue worker replays every lap and race, 1 to 6 seconds each,
        // for everybody. The shortest lap takes about a minute, so nobody
        // drives 80 an hour; 30 a minute let one account fill the queue.
        self::account('game-lap', perMinute: 6, perHour: 80);
        self::account('game-race', perMinute: 3, perHour: 60);
        self::account('game-session', perMinute: 30, perHour: 400);
        self::account('game-session-events', perMinute: 120, perHour: 2400);
    }

    private static function read(string $name, int $perClient, int $perAddress, ?int $perAddressHour = null): void
    {
        RateLimiter::for($name, function (Request $request) use ($perClient, $perAddress, $perAddressHour): array {
            $user = $request->user();

            if ($user !== null) {
                return [Limit::perMinute($perClient)->by('user:'.$user->getAuthIdentifier())];
            }

            $address = (string) $request->ip();

            return array_values(array_filter([
                Limit::perMinute($perClient)->by('client:'.sha1($address.'|'.$request->userAgent())),
                Limit::perMinute($perAddress)->by('address:'.$address),
                $perAddressHour === null ? null : Limit::perHour($perAddressHour)->by('address-hour:'.$address),
            ]));
        });
    }

    /** Behind 'auth'; the address stands in only if that ever changes. */
    private static function account(string $name, int $perMinute, int $perHour): void
    {
        RateLimiter::for($name, function (Request $request) use ($perMinute, $perHour): array {
            $who = (string) ($request->user()?->getAuthIdentifier() ?? $request->ip());

            return [
                Limit::perMinute($perMinute)->by('minute:'.$who),
                Limit::perHour($perHour)->by('hour:'.$who),
            ];
        });
    }
}
