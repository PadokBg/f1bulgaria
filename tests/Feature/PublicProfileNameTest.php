<?php

declare(strict_types=1);

use App\Models\User;
use Inertia\Testing\AssertableInertia as Assert;

it('shows the short name on the public profile, which every board links to', function () {
    $user = User::factory()->create(['name' => 'Иван Петров']);

    $this->get(route('profiles.show', $user))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->component('Profile/Show')
            ->where('profile.name', 'Иван П.')
            ->where('profile', fn ($profile): bool => ! str_contains(
                json_encode($profile, JSON_UNESCAPED_UNICODE),
                'Петров',
            )));
});

it('keeps the full name on the member\'s own profile settings', function () {
    $user = User::factory()->create(['name' => 'Иван Петров']);

    $this->actingAs($user)
        ->get(route('profile.edit'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page->where('auth.user.name', 'Иван Петров'));
});

it('puts the short name in the tab and on the share card, never the full one', function () {
    $user = User::factory()->create(['name' => 'Иван Петров']);

    $html = $this->get(route('profiles.show', $user))
        ->assertInertia(fn (Assert $page) => $page->where('seoTitle', 'Иван П. — Падок'))
        ->getContent();

    expect($html)->toContain('<title>Иван П. — Падок</title>')
        ->toContain('property="og:title" content="Иван П."')
        ->not->toContain('Петров');
});
