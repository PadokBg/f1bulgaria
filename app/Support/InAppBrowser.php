<?php

declare(strict_types=1);

namespace App\Support;

/**
 * The in-app browser a user agent belongs to: the webview Instagram,
 * Facebook, Messenger, Telegram, Viber or TikTok opens a link in. Story and
 * channel traffic arrives there, and those webviews differ from the real
 * browser (no fullscreen, share and audio quirks), so game sessions and guest
 * visits both record it.
 *
 * Derived on the server from the request's User-Agent header rather than sent
 * by the page: it needs no client code, and a value the page could write
 * would only be a less reliable copy of the same header. Known gap: Telegram
 * is recognisable on Android only ("Telegram-Android/…"); its iOS in-app
 * browser sends a plain Safari user agent and counts as NONE.
 */
final class InAppBrowser
{
    /** A regular browser (or one this list does not know). */
    public const NONE = 'none';

    /**
     * Most specific first: the Messenger webview also carries Facebook's FBAV
     * token, so `facebook` must come after `messenger`.
     *
     * @var array<string, string>
     */
    private const PATTERNS = [
        'instagram' => '/\bInstagram\b/i',
        'messenger' => '/FBAN\/Messenger|FB_IAB\/(Orca|MESSENGER)|MessengerLite/i',
        'facebook' => '/FBAN\/|FBAV\/|FB_IAB\/|FBIOS|FB4A/i',
        'telegram' => '/Telegram-Android/i',
        'viber' => '/\bViber\b/i',
        'tiktok' => '/musical_ly|BytedanceWebview|\bTikTok\b/i',
    ];

    /**
     * Every value detect() can return — the validation list.
     *
     * @return list<string>
     */
    public static function values(): array
    {
        return [...array_keys(self::PATTERNS), self::NONE];
    }

    public static function detect(?string $userAgent): string
    {
        foreach (self::PATTERNS as $app => $pattern) {
            if (preg_match($pattern, (string) $userAgent) === 1) {
                return $app;
            }
        }

        return self::NONE;
    }
}
