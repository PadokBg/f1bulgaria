<?php

use App\Models\User;
use Illuminate\Auth\Notifications\ResetPassword;
use Illuminate\Support\Facades\Exceptions;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Notification;
use Symfony\Component\Mailer\Exception\TransportException;
use Symfony\Component\Mailer\SentMessage;
use Symfony\Component\Mailer\Transport\AbstractTransport;

/** Refuses every mail, as Resend does once the limit of the day is used up. */
function refuseResetMails(): void
{
    Mail::extend('refusing', fn () => new class extends AbstractTransport
    {
        protected function doSend(SentMessage $message): void
        {
            throw new TransportException('Request to Resend API failed. Reason: You have reached your daily email sending quota..');
        }

        public function __toString(): string
        {
            return 'refusing://';
        }
    });

    config(['mail.mailers.refusing' => ['transport' => 'refusing'], 'mail.default' => 'refusing']);
}

test('reset password link screen can be rendered', function () {
    $response = $this->get('/forgot-password');

    $response->assertStatus(200);
});

test('reset password link can be requested', function () {
    Notification::fake();

    $user = User::factory()->create();

    $this->post('/forgot-password', ['email' => $user->email]);

    Notification::assertSentTo($user, ResetPassword::class);
});

test('reset password screen can be rendered', function () {
    Notification::fake();

    $user = User::factory()->create();

    $this->post('/forgot-password', ['email' => $user->email]);

    Notification::assertSentTo($user, ResetPassword::class, function ($notification) {
        $response = $this->get('/reset-password/'.$notification->token);

        $response->assertStatus(200);

        return true;
    });
});

test('password can be reset with valid token', function () {
    Notification::fake();

    $user = User::factory()->create();

    $this->post('/forgot-password', ['email' => $user->email]);

    Notification::assertSentTo($user, ResetPassword::class, function ($notification) use ($user) {
        $response = $this->post('/reset-password', [
            'token' => $notification->token,
            'email' => $user->email,
            'password' => 'password',
            'password_confirmation' => 'password',
        ]);

        $response
            ->assertSessionHasNoErrors()
            ->assertRedirect(route('login'));

        return true;
    });
});

test('the form answers alike with an account, without one and when asked twice', function () {
    Notification::fake();

    $user = User::factory()->create();

    foreach ([$user->email, $user->email, 'nobody@example.test'] as $email) {
        $this->post('/forgot-password', ['email' => $email])
            ->assertSessionHasNoErrors()
            ->assertSessionHas('status', __('passwords.sent'));
    }

    Notification::assertSentToTimes($user, ResetPassword::class, 1);
});

test('a refused reset mail is answered on the form instead of an error page, and logged once', function () {
    Exceptions::fake();
    refuseResetMails();

    $user = User::factory()->create();

    $this->from('/forgot-password')
        ->post('/forgot-password', ['email' => $user->email])
        ->assertRedirect('/forgot-password')
        ->assertSessionHasErrors(['email' => 'В момента не можем да изпратим имейл. Опитай пак по-късно или влез с Google.']);

    Exceptions::assertReportedCount(1);
    Exceptions::assertReported(TransportException::class);
});

test('while the provider refuses, an unknown address reads the same sentence', function () {
    Exceptions::fake();
    $this->travelTo('2027-01-11 18:00:00');
    refuseResetMails();

    $user = User::factory()->create();

    foreach ([$user->email, 'nobody@example.test', $user->email] as $email) {
        $this->post('/forgot-password', ['email' => $email])
            ->assertSessionHasErrors(['email' => __('passwords.refused')]);
    }

    // The provider counts by the UTC day: with the new one the memory is gone.
    $this->travelTo('2027-01-12 00:01:00');

    $this->post('/forgot-password', ['email' => 'nobody@example.test'])
        ->assertSessionHasNoErrors()
        ->assertSessionHas('status', __('passwords.sent'));
});

test('a mail that goes through again ends the refusal for everybody', function () {
    Exceptions::fake();
    refuseResetMails();

    $this->post('/forgot-password', ['email' => User::factory()->create()->email])
        ->assertSessionHasErrors('email');

    config(['mail.default' => 'array']);

    foreach ([User::factory()->create()->email, 'nobody@example.test'] as $email) {
        $this->post('/forgot-password', ['email' => $email])
            ->assertSessionHasNoErrors()
            ->assertSessionHas('status', __('passwords.sent'));
    }
});
