<?php

declare(strict_types=1);

use App\Support\MarkdownText;
use Illuminate\Mail\Markdown;

/**
 * A name the way a mail template prints it: `{{ MarkdownText::escape($name) }}`
 * compiles to e(…), and the mail's Markdown is parsed after Blade has run.
 */
function nameInMail(string $name, string $before = '', string $after = ''): string
{
    return (string) Markdown::parse($before.e(MarkdownText::escape($name)).$after);
}

it('leaves an ordinary name untouched', function () {
    expect(MarkdownText::escape('Иван П.'))->toBe('Иван П.')
        ->and(MarkdownText::escape('Анна-Мария Г.'))->toBe('Анна-Мария Г.')
        ->and(MarkdownText::escape(null))->toBe('');
});

it('adds no backslashes the plain-text part would show for characters Blade or CommonMark already handle', function () {
    expect(MarkdownText::escape('ivan_p'))->toBe('ivan_p')
        ->and(MarkdownText::escape('Иван <3'))->toBe('Иван <3');
});

it('shows „<" to the recipient instead of a double-escaped entity', function () {
    $html = nameInMail('Иван <3');

    expect($html)->toContain('Иван &lt;3')
        ->and($html)->not->toContain('&amp;lt;')
        ->and($html)->not->toContain('\\');
});

it('turns a name that spells a link into plain text', function () {
    $html = nameInMail('[Печелиш iPhone](https://evil.example)');

    expect($html)->not->toContain('<a ')
        ->and($html)->toContain('[Печелиш iPhone](https://evil.example)');
});

it('keeps autolinks and inline HTML out without escaping angle brackets', function () {
    $html = nameInMail('<https://e.vil><b>x</b>');

    expect($html)->not->toContain('<a ')
        ->and($html)->not->toContain('<b>');
});

it('neutralises emphasis, inline code and table pipes', function () {
    $html = nameInMail('*x*`z`|w', '| a | b |'."\n".'| --- | --- |'."\n".'| ', ' | 1 |');

    expect($html)->not->toContain('<em>')
        ->and($html)->not->toContain('<code>')
        // The pipe stays inside its cell instead of opening a third column.
        ->and(substr_count($html, '<td'))->toBe(2);
});

it('escapes a backslash first so it cannot unescape the next character', function () {
    expect(nameInMail('\\[x](https://e.vil)'))->not->toContain('<a ');
});
