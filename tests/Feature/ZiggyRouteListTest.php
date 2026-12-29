<?php

declare(strict_types=1);

use Tighten\Ziggy\Ziggy;

/**
 * Route names in the Ziggy list that @routes embeds in every HTML page.
 *
 * @return list<string>
 */
function ziggyRouteNames(): array
{
    return array_keys((new Ziggy)->toArray()['routes']);
}

it('keeps admin and framework internals out of the Ziggy route list', function (): void {
    $internal = array_values(array_filter(
        ziggyRouteNames(),
        fn (string $name): bool => (bool) preg_match('/^(filament|livewire|default\.livewire|sanctum|storage|boost)\./', $name),
    ));

    expect(ziggyRouteNames())->not->toBeEmpty()
        ->and($internal)->toBe([]);
});

it('still lists every route name the JavaScript passes to route() or hasRoute()', function (): void {
    $used = [];
    $files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator(resource_path('js'), FilesystemIterator::SKIP_DOTS));

    foreach ($files as $file) {
        // ziggy.js is the generated route table itself (npm run build).
        if (! preg_match('/\.(vue|js)$/', $file->getFilename()) || $file->getFilename() === 'ziggy.js') {
            continue;
        }

        $source = (string) file_get_contents($file->getPathname());
        preg_match_all('/\b(?:route|hasRoute)\(\s*[\'"]([A-Za-z0-9_.-]+)[\'"]/', $source, $calls);
        // Nav arrays name their routes as data: { route: 'news.index' }.
        preg_match_all('/\broute\s*:\s*[\'"]([A-Za-z0-9_.-]+)[\'"]/', $source, $navItems);
        array_push($used, ...$calls[1], ...$navItems[1]);
    }

    expect($used)->not->toBeEmpty()
        ->and(array_values(array_diff(array_unique($used), ziggyRouteNames())))->toBe([]);
});

it('does not publish admin route names in the page HTML', function (): void {
    $this->get('/')
        ->assertOk()
        ->assertSee('"news.index"', false)
        ->assertDontSee('filament.admin', false);
});
