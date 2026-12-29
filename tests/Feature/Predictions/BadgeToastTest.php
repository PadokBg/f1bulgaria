<?php

declare(strict_types=1);

use App\Models\Badge;
use App\Models\User;
use Inertia\Testing\AssertableInertia as Assert;

function awardBadge(User $user, ?string $seenAt = null): Badge
{
    $badge = Badge::factory()->create();
    $user->badges()->attach($badge->id, ['awarded_at' => now(), 'seen_at' => $seenAt]);

    return $badge;
}

it('подава невидените значки като споделен prop на всяка страница', function () {
    $user = User::factory()->create();
    $badge = awardBadge($user);

    $this->actingAs($user)
        ->get('/calendar')
        ->assertInertia(fn (Assert $page) => $page
            ->has('newBadges', 1)
            ->where('newBadges.0.slug', $badge->slug)
            ->where('newBadges.0.name', $badge->name)
        );
});

it('не подава вече видените значки', function () {
    $user = User::factory()->create();
    awardBadge($user, seenAt: now()->toDateTimeString());

    $this->actingAs($user)
        ->get('/calendar')
        ->assertInertia(fn (Assert $page) => $page->has('newBadges', 0));
});

it('гостът получава празен списък', function () {
    $this->get('/calendar')
        ->assertInertia(fn (Assert $page) => $page->has('newBadges', 0));
});

it('POST маркира значките като видени и тостът изчезва', function () {
    $user = User::factory()->create();
    awardBadge($user);

    $this->actingAs($user)->post('/badges/seen')->assertRedirect();

    $this->actingAs($user)
        ->get('/calendar')
        ->assertInertia(fn (Assert $page) => $page->has('newBadges', 0));
});

it('POST не пипа чуждите значки', function () {
    $me = User::factory()->create();
    $other = User::factory()->create();
    awardBadge($me);
    $otherBadge = awardBadge($other);

    $this->actingAs($me)->post('/badges/seen')->assertRedirect();

    $this->actingAs($other)
        ->get('/calendar')
        ->assertInertia(fn (Assert $page) => $page
            ->has('newBadges', 1)
            ->where('newBadges.0.slug', $otherBadge->slug)
        );
});

it('маркира само значките, които тостът е показал', function () {
    $user = User::factory()->create();
    $shown = awardBadge($user);
    $wonMeanwhile = awardBadge($user);

    $this->actingAs($user)->post('/badges/seen', ['slugs' => [$shown->slug, 'no-such-badge', ['x']]])->assertRedirect();

    $this->get('/calendar')->assertInertia(fn (Assert $page) => $page
        ->has('newBadges', 1)
        ->where('newBadges.0.slug', $wonMeanwhile->slug));

    // An empty list names none; no list at all is a page from before it.
    $this->postJson('/badges/seen', ['slugs' => []])->assertRedirect();
    $this->get('/calendar')->assertInertia(fn (Assert $page) => $page->has('newBadges', 1));

    $this->post('/badges/seen')->assertRedirect();
    $this->get('/calendar')->assertInertia(fn (Assert $page) => $page->has('newBadges', 0));
});

it('отказва списък, дълъг повече от петдесет, или нещо, което не е списък', function (mixed $slugs) {
    $user = User::factory()->create();
    awardBadge($user);

    $this->actingAs($user)->postJson('/badges/seen', ['slugs' => $slugs])
        ->assertUnprocessable()
        ->assertJsonValidationErrors('slugs');

    $this->get('/calendar')->assertInertia(fn (Assert $page) => $page->has('newBadges', 1));
})->with([
    'too many' => [fn (): array => array_fill(0, 51, 'streak-3')],
    'a text' => ['streak-3'],
]);

it('гостът не може да маркира', function () {
    $this->post('/badges/seen')->assertRedirect('/login');
});

/** @return array{0: User, 1: Badge, 2: Badge} the member, a badge of the league and one of the game, both new */
function memberWithNewGameBadge(array $attributes = []): array
{
    $user = User::factory()->create($attributes);
    $league = awardBadge($user);
    $game = Badge::query()->where('slug', 'game-first-lap')->firstOrFail();
    $user->badges()->attach($game->id, ['awarded_at' => now(), 'seen_at' => null]);

    return [$user, $league, $game];
}

it('names no badge of the game while the profile hides them, and brings it when the game opens', function () {
    config(['features.game' => false, 'features.game_opens_at' => '2027-01-11T10:30']);
    [$user, $league, $game] = memberWithNewGameBadge();

    $this->actingAs($user)->get('/calendar')->assertInertia(fn (Assert $page) => $page
        ->has('newBadges', 1)
        ->where('newBadges.0.slug', $league->slug));

    // Closing the notice says nothing about the badge it did not show, not
    // even when the request names it.
    $this->post('/badges/seen', ['slugs' => [$game->slug]])->assertRedirect();
    $this->post('/badges/seen')->assertRedirect();
    $this->get('/calendar')->assertInertia(fn (Assert $page) => $page->has('newBadges', 0));

    config(['features.game' => true]);

    $this->get('/calendar')->assertInertia(fn (Assert $page) => $page
        ->has('newBadges', 1)
        ->where('newBadges.0.slug', $game->slug));

    $this->post('/badges/seen')->assertRedirect();
    $this->get('/calendar')->assertInertia(fn (Assert $page) => $page->has('newBadges', 0));
});

it('shows the admin the new badges of the game in the lock too', function () {
    config(['features.game' => false, 'features.game_opens_at' => '2027-01-11T10:30']);
    [$admin] = memberWithNewGameBadge(['is_admin' => true]);

    $this->actingAs($admin)->get('/calendar')->assertInertia(fn (Assert $page) => $page->has('newBadges', 2));
});
