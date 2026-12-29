<?php

declare(strict_types=1);

/** Relative luminance, WCAG 2.2. */
function mailLuminance(string $hex): float
{
    [$red, $green, $blue] = array_map(function (string $pair): float {
        $channel = hexdec($pair) / 255;

        return $channel <= 0.04045 ? $channel / 12.92 : (($channel + 0.055) / 1.055) ** 2.4;
    }, str_split(ltrim($hex, '#'), 2));

    return 0.2126 * $red + 0.7152 * $green + 0.0722 * $blue;
}

it('keeps the footer of the mails readable on its ground', function (string $selector) {
    $css = (string) file_get_contents(resource_path('views/vendor/mail/html/themes/padok.css'));

    preg_match('/^\.wrapper \{[^}]*background-color: (#[0-9a-f]{6});/m', $css, $ground);
    preg_match('/^'.preg_quote($selector, '/').' \{[^}]*?(?<![-\w])color: (#[0-9a-f]{6});/m', $css, $text);

    expect((mailLuminance($ground[1]) + 0.05) / (mailLuminance($text[1]) + 0.05))->toBeGreaterThanOrEqual(4.5);
})->with(['.footer p', '.footer a']);
