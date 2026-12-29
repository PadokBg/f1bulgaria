<?php

declare(strict_types=1);

use App\Mail\QuizWeeklyMail;
use App\Models\NewsletterSubscriber;
use App\Models\QuizQuestion;
use App\Models\User;
use App\Services\Newsletter\NewsletterAudience;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\URL;

/*
 * Somebody can stand in both lists: an account, and the same address signed up
 * in the footer. The account decides. A member who stopped the mails or is
 * blocked must not get them after all as a „subscriber without account“.
 */

function audienceSubscriber(string $email): NewsletterSubscriber
{
    return NewsletterSubscriber::create(['email' => $email, 'unsubscribe_token' => md5($email)]);
}

it('брои за абонат без акаунт само адрес, който наистина няма акаунт', function () {
    User::factory()->create(['email' => 'igrach@example.bg']);
    User::factory()->create(['email' => 'Sprial@example.bg', 'email_opt_out_at' => now()]);
    User::factory()->create(['email' => 'blokiran@example.bg', 'banned_at' => now()]);

    foreach (['igrach', 'sprial', 'blokiran', 'abonat'] as $name) {
        audienceSubscriber("{$name}@example.bg");
    }

    $audience = app(NewsletterAudience::class);

    expect($audience->users()->pluck('email')->all())->toBe(['igrach@example.bg'])
        ->and($audience->subscribersWithoutAccount($audience->users())->pluck('email')->all())->toBe(['abonat@example.bg']);
});

it('след „Спри имейлите“ понеделнишкото писмо не идва и през бюлетина, а ново записване го връща', function () {
    Mail::fake();
    config(['features.quiz' => true]);
    QuizQuestion::factory()->create();

    $member = User::factory()->create(['email' => 'maria@example.bg']);
    audienceSubscriber('maria@example.bg');

    $this->get(URL::signedRoute('newsletter.user-unsubscribe', ['user' => $member->id]));
    $this->artisan('padok:quiz-monday')->assertSuccessful();

    Mail::assertNothingSent();

    $this->post(route('newsletter.subscribe'), ['email' => 'Maria@example.bg'])
        ->assertSessionHas('success');
    $this->artisan('padok:quiz-monday', ['--force' => true])->assertSuccessful();

    // Once, as a member: the link under the mail stops the account's mails.
    Mail::assertSentCount(1);
    Mail::assertSent(QuizWeeklyMail::class, fn (QuizWeeklyMail $mail): bool => $mail->hasTo('maria@example.bg')
        && $mail->unsubscribeToken === null);
});

it('с изтрития акаунт спрените имейли не тръгват пак през бюлетина', function () {
    $stopped = User::factory()->create(['email' => 'Maria@example.bg']);
    $blocked = User::factory()->create(['email' => 'blokiran@example.bg', 'banned_at' => now()]);
    // He never stopped anything: the newsletter is a wish of its own.
    $reader = User::factory()->create(['email' => 'chitatel@example.bg']);

    foreach (['maria', 'blokiran', 'chitatel'] as $name) {
        audienceSubscriber("{$name}@example.bg");
    }

    $this->get(URL::signedRoute('newsletter.user-unsubscribe', ['user' => $stopped->id]));
    $this->actingAs($stopped->fresh())->delete('/profile', ['password' => 'password'])->assertRedirect('/');
    $blocked->delete();
    $reader->delete();

    $audience = app(NewsletterAudience::class);

    expect(User::query()->count())->toBe(0)
        ->and($audience->subscribersWithoutAccount($audience->users())->pluck('email')->all())->toBe(['chitatel@example.bg']);
});

it('записването във футъра не пуска имейлите на друг човек, нито на блокиран', function () {
    $other = User::factory()->create(['email_opt_out_at' => now()]);
    $blocked = User::factory()->create(['email' => 'blokiran@example.bg', 'banned_at' => now()]);

    $this->post(route('newsletter.subscribe'), ['email' => 'blokiran@example.bg']);

    $audience = app(NewsletterAudience::class);

    expect($other->fresh()->email_opt_out_at)->not->toBeNull()
        ->and($blocked->fresh()->isBanned())->toBeTrue()
        ->and($audience->users())->toBeEmpty()
        ->and($audience->subscribersWithoutAccount($audience->users()))->toBeEmpty();
});
