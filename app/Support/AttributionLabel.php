<?php

declare(strict_types=1);

namespace App\Support;

/**
 * One attribution label — `src` or a `utm_*` value — cleaned up the way it
 * arrives from a link anyone can write.
 *
 * Labels come from URLs we do not control (a forwarded link, an ad manager's
 * dynamic parameter), so a bad label must never cost the visit or the
 * registration it rides on: it is dropped, not rejected. Only short lowercase
 * codes survive, which also keeps free text (a name, an e-mail pasted into a
 * campaign field) out of the database by construction.
 */
final class AttributionLabel
{
    /** Lowercase letters, digits, dot, underscore and dash; starts with a letter or digit. */
    public const PATTERN = '/^[a-z0-9][a-z0-9._-]*$/';

    public static function normalize(mixed $value, int $maxLength = 32): ?string
    {
        if (is_int($value)) {
            $value = (string) $value;
        }

        if (! is_string($value)) {
            return null;
        }

        // „Facebook Ads" and "facebook-ads" are the same campaign to a human.
        $label = (string) preg_replace('/\s+/u', '-', mb_strtolower(trim($value)));

        if ($label === '' || preg_match(self::PATTERN, $label) !== 1 || strlen($label) > $maxLength) {
            return null;
        }

        return $label;
    }
}
