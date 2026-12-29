<?php

declare(strict_types=1);

namespace App\Support;

/**
 * The short public form of a member's name: „Иван Петров" → „Иван П.".
 *
 * The register field asks for „Име" with autocomplete="name", so most accounts
 * hold a real full name, while the privacy policy promises „име (псевдоним)".
 * Every board, promo and post that shows other members therefore goes through
 * this one function instead of printing users.name.
 *
 * Idempotent on purpose: several layers (a leaderboard service, then a
 * Telegram formatter) may apply it to the same string.
 */
class PublicName
{
    public static function short(?string $name): string
    {
        $tokens = preg_split('/\s+/u', trim((string) $name), -1, PREG_SPLIT_NO_EMPTY) ?: [];

        if (count($tokens) < 2) {
            return $tokens[0] ?? '';
        }

        $first = $tokens[0];

        // The initial is the first letter of the LAST token, so „Иван Петров
        // Георгиев" and „Иван Петров-Георгиев" do not leak a middle name. A
        // last token without letters („Max 33", „Иван (7)") is dropped rather
        // than rendered as „Max 3.".
        if (preg_match('/\p{L}/u', (string) end($tokens), $match) !== 1) {
            return $first;
        }

        return $first.' '.mb_strtoupper($match[0]).'.';
    }
}
