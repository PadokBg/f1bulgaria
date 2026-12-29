<?php

declare(strict_types=1);

use App\Models\User;

/*
 * The site speaks Bulgarian only. The two mistakes people make most often on
 * the auth forms, a wrong and a short password, answered with the framework's
 * English lines.
 */

test('a wrong password is answered in Bulgarian', function (): void {
    $user = User::factory()->create();

    $this->post('/login', ['email' => $user->email, 'password' => 'not-this-one'])
        ->assertSessionHasErrors(['email' => 'Имейлът или паролата не са верни.']);
});

test('an empty sign-in form is answered in Bulgarian', function (): void {
    $this->post('/login', ['email' => '', 'password' => ''])
        ->assertSessionHasErrors([
            'email' => 'Това поле е задължително.',
            'password' => 'Това поле е задължително.',
        ]);
});

test('a short password at sign-up is answered in Bulgarian', function (): void {
    $this->post('/register', [
        'name' => 'Иван Петров',
        'email' => 'ivan@example.test',
        'password' => 'abc',
        'password_confirmation' => 'abc',
        'age_confirmed' => '1',
    ])->assertSessionHasErrors(['password' => 'Напиши поне 8 знака.']);
});

test('the reset link for an unknown address is answered in Bulgarian', function (): void {
    $response = $this->post('/forgot-password', ['email' => 'nobody@example.test']);

    $texts = implode(' ', [...(session('errors')?->all() ?? []), (string) session('status')]);

    $response->assertRedirect();
    expect($texts)->toMatch('/\p{Cyrillic}/u')->not->toMatch('/[A-Za-z]{4,}/');
});
