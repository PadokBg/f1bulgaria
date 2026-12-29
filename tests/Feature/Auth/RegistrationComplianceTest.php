<?php

declare(strict_types=1);

use App\Models\User;
use Inertia\Testing\AssertableInertia as Assert;

/*
 * Growth plan §8: the register form asks for a name OR a nickname, requires
 * the terms' 16+ attestation, links the Terms and the Privacy policy, and
 * remembers the label of the link that brought the person here — as a hidden
 * field, without a cookie.
 */

function registrationPayload(array $overrides = []): array
{
    return [
        'name' => 'Бързия',
        'email' => 'barziya@example.bg',
        'password' => 'parola-dostatychno-dylga',
        'password_confirmation' => 'parola-dostatychno-dylga',
        'age_confirmed' => '1',
        ...$overrides,
    ];
}

it('отказва регистрация без потвърдени 16 години и казва защо на български', function () {
    $payload = registrationPayload();
    unset($payload['age_confirmed']);

    $this->post('/register', $payload)
        ->assertSessionHasErrors(['age_confirmed' => 'Регистрацията е за хора с навършени 16 години.']);

    $this->post('/register', registrationPayload(['age_confirmed' => '0']))
        ->assertSessionHasErrors('age_confirmed');

    $this->assertGuest();
    expect(User::query()->count())->toBe(0);
});

it('пази кога е потвърдена възрастта и етикета на линка', function () {
    $this->post('/register', registrationPayload(['source' => 'Game']))->assertRedirect();

    $user = User::query()->sole();

    expect($user->signup_source)->toBe('game')
        ->and($user->age_confirmed_at)->not->toBeNull();
});

it('регистрира и с лош етикет — просто не го пази', function (mixed $source) {
    $this->post('/register', registrationPayload(['source' => $source]))->assertRedirect();

    $this->assertAuthenticated();
    expect(User::query()->sole()->signup_source)->toBeNull();
})->with([
    'имейл' => 'ivan@mail.bg',
    'твърде дълъг' => str_repeat('x', 33),
    'празен' => '',
]);

it('не позволява етикетът да се смени после през профила', function () {
    $this->post('/register', registrationPayload(['source' => 'facebook']))->assertRedirect();
    $user = User::query()->sole();

    $this->actingAs($user)->patch(route('profile.update'), [
        'name' => 'Бързия',
        'email' => 'barziya@example.bg',
        'signup_source' => 'hacked',
        'age_confirmed_at' => null,
    ]);

    expect($user->fresh()->signup_source)->toBe('facebook')
        ->and($user->fresh()->age_confirmed_at)->not->toBeNull();
});

it('подава етикета от адреса на страницата към скритото поле', function (string $query, ?string $expected) {
    $this->get('/register'.$query)
        ->assertOk()
        ->assertInertia(fn (Assert $page) => $page
            ->component('Auth/Register')
            ->where('source', $expected));
})->with([
    'вътрешен src' => ['?src=game', 'game'],
    'utm пред src' => ['?src=home&utm_source=Facebook', 'facebook'],
    'без етикет' => ['', null],
    'лош етикет' => ['?src=%3Cscript%3E', null],
]);

it('бутонът за Google носи бележката за 16 години и линковете навсякъде, където го има', function () {
    // Google creates accounts from /login too — the game's „save your lap" path
    // lands there — so the notice lives in the button, not on one page.
    $button = file_get_contents(resource_path('js/Components/GoogleButton.vue'));

    expect($button)
        ->toContain('С вход през Google потвърждаваш, че имаш навършени 16 години')
        ->toContain("route('terms')")
        ->toContain("route('privacy')");

    foreach (['Login', 'Register'] as $page) {
        expect(file_get_contents(resource_path("js/Pages/Auth/{$page}.vue")))->toContain('<GoogleButton');
    }
});

it('на старата страница, която не знае за отметката, казва на имейла да се презареди', function () {
    // The page as it was before the release sends no such field and shows no
    // error for it: the passwords went empty and nothing else happened.
    $payload = registrationPayload();
    unset($payload['age_confirmed']);

    $this->post('/register', $payload)
        ->assertSessionHasErrors(['email' => 'Обновихме тази страница. Презареди я и опитай пак.']);

    $this->assertGuest();
    expect(User::query()->count())->toBe(0);
});

it('на новата страница празната отметка си остава грешка само на отметката', function (mixed $unticked) {
    $this->post('/register', registrationPayload(['age_confirmed' => $unticked]))
        ->assertSessionHasErrors('age_confirmed')
        ->assertSessionDoesntHaveErrors('email');
})->with(['false' => [false], 'нула' => ['0'], 'празно' => ['']]);
