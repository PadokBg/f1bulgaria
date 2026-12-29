<?php

declare(strict_types=1);

use App\Models\Race;
use App\Models\Season;
use App\Models\User;
use Inertia\Testing\AssertableInertia as Assert;
use Laravel\Socialite\Facades\Socialite;
use Laravel\Socialite\Two\User as SocialiteUser;

/*
 * A guest who drove a lap and pressed the game's „Регистрирай се"
 * (/register?src=game) goes back to the game after signing up, where the
 * pending run is sent on its own — not to the next race's prediction form.
 * The return path is one fixed route; nothing from the request decides it.
 */

beforeEach(function () {
    config(['features.game' => true]);

    // An open round exists, so "today's landing" is distinguishable from /game.
    $season = Season::factory()->create(['is_current' => true]);
    $this->nextRace = Race::factory()->create([
        'season_id' => $season->id,
        'qualifying_datetime_utc' => now()->addDays(3),
        'race_datetime_utc' => now()->addDays(4),
    ]);
});

/**
 * @return array<string, string>
 */
function gameSignupForm(string $email = 'gost@example.bg', ?string $source = 'game'): array
{
    return array_filter([
        'name' => 'Гост Пилот',
        'email' => $email,
        'password' => 'password',
        'password_confirmation' => 'password',
        'age_confirmed' => '1',
        'source' => $source,
    ], fn (?string $value): bool => $value !== null);
}

it('връща регистрирания от играта обратно в играта', function () {
    $this->get('/register?src=game')
        ->assertOk()
        ->assertSessionHas('url.intended', route('game', absolute: false));

    $this->post('/register', gameSignupForm())
        ->assertRedirect(route('game', absolute: false));

    $this->assertAuthenticated();
    expect(User::query()->sole()->signup_source)->toBe('game');
});

it('разпознава етикета след нормализиране', function () {
    $this->get('/register?src=%20GAME%20')
        ->assertSessionHas('url.intended', route('game', absolute: false));
});

it('не пипа вече заделен intended — пътят през /game/save-lap печели', function () {
    // The guest's „Запази времето" goes through the auth middleware first,
    // which stores /game/save-lap as the intended URL.
    $this->get(route('game.save-lap'))->assertRedirect(route('login'));
    $saveLap = session('url.intended');

    expect($saveLap)->toEndWith('/game/save-lap');

    $this->get('/register?src=game')->assertSessionHas('url.intended', $saveLap);

    $this->post('/register', gameSignupForm())->assertRedirect($saveLap);
});

it('не презаписва чужд intended от друго място в сайта', function () {
    $this->withSession(['url.intended' => url('/profile')])
        ->get('/register?src=game')
        ->assertSessionHas('url.intended', url('/profile'));
});

it('без етикета на играта праща към днешното място — следващия отворен кръг', function (array $query) {
    $this->get(route('register', $query))
        ->assertOk()
        ->assertSessionMissing('url.intended');

    $this->post('/register', gameSignupForm(source: $query['src'] ?? null))
        ->assertRedirect(route('races.show', $this->nextRace->id, absolute: false));
})->with([
    'без етикет' => [[]],
    'от началната' => [['src' => 'home']],
    'подобен, но друг етикет' => [['src' => 'games']],
]);

it('никога не взима пътя за връщане от заявката', function () {
    $this->get('/register?src=game&redirect=https://evil.example&intended=//evil.example')
        ->assertSessionHas('url.intended', route('game', absolute: false));

    $this->flushSession();

    // A label that is a URL is not a label at all.
    $this->get('/register?src=https://evil.example')->assertSessionMissing('url.intended');
});

it('не праща към играта, когато тя е изключена', function () {
    config(['features.game' => false]);

    $this->get('/register?src=game')->assertSessionMissing('url.intended');

    $this->post('/register', gameSignupForm())
        ->assertRedirect(route('races.show', $this->nextRace->id, absolute: false));
});

it('бутонът за Google на същата страница също връща в играта', function () {
    $this->get('/register?src=game')->assertOk();

    Socialite::shouldReceive('driver->user')->andReturn((new SocialiteUser)->map([
        'id' => 'g-game-1',
        'name' => 'Гост Пилот',
        'email' => 'gost.google@example.bg',
    ]));

    $this->get(route('google.callback'))->assertRedirect(route('game', absolute: false));

    $this->assertAuthenticated();
});

it('входът от играта пази етикета и за регистрацията под формата', function () {
    // The guest's „Вход" goes through the auth middleware to /login; a guest
    // without a profile then registers from the login page's own link.
    $this->get(route('game.save-lap'))->assertRedirect(route('login'));

    $this->get(route('login'))
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->component('Auth/Login')
            ->where('registerSource', 'game'));
});

it('обикновеният вход не слага етикет на регистрацията', function () {
    $this->get(route('login'))
        ->assertInertia(fn (Assert $page) => $page->where('registerSource', null));

    $this->withSession(['url.intended' => url('/profile')])
        ->get(route('login'))
        ->assertInertia(fn (Assert $page) => $page->where('registerSource', null));

    // A look-alike path is not the game.
    $this->withSession(['url.intended' => url('/gameplay')])
        ->get(route('login'))
        ->assertInertia(fn (Assert $page) => $page->where('registerSource', null));
});
