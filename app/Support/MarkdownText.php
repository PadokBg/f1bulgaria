<?php

declare(strict_types=1);

namespace App\Support;

/**
 * Member-supplied text (a display name) placed inside a Markdown mail, always
 * as `{{ MarkdownText::escape($name) }}`.
 *
 * Blade's {{ }} escapes HTML but not Markdown, so a name like
 * „[Печелиш iPhone](https://…)" would reach every recipient of a mass mail as
 * a clickable link from padok.bg. Only what Blade leaves through is escaped
 * here: link brackets, inline code, table pipes and `*` emphasis.
 *
 * Deliberately NOT escaped:
 *  - `<` and `>` — Blade already turns them into &lt;/&gt;, which CommonMark
 *    never re-reads as a tag or an autolink; a backslash in front would show
 *    up as a literal „&lt;" in the HTML part.
 *  - `_` — CommonMark ignores intraword underscores („ivan_p"), and the plain
 *    text part is the raw Markdown, where every escape shows as a backslash.
 */
class MarkdownText
{
    private const SPECIAL = ['\\', '[', ']', '*', '`', '|'];

    public static function escape(?string $text): string
    {
        return str_replace(
            self::SPECIAL,
            array_map(fn (string $char): string => '\\'.$char, self::SPECIAL),
            (string) $text,
        );
    }
}
