<?php

declare(strict_types=1);

use App\Mail\GameEngineUpdateMail;
use App\Models\DeferredMail;
use App\Models\MailDailyUsage;
use App\Models\User;
use App\Services\Mail\BulkMailer;
use App\Services\Mail\MailQuota;
use Carbon\CarbonImmutable;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Symfony\Component\Mailer\Exception\TransportException;
use Symfony\Component\Mailer\SentMessage;
use Symfony\Component\Mailer\Transport\AbstractTransport;

/*
 * Масовите писма вървят през отделна поща (mail.bulk_mailer), за да не
 * изяждат лимита на обичайната, през която минават новите пароли. Каквото и
 * да стане с нея, писмо не бива да се губи и никой да не го получи два пъти.
 */

/** Отказва всяко писмо с грешка, която не е за лимита (спрян профил, грешен ключ, прекъсната връзка). */
final class RefusingTestTransport extends AbstractTransport
{
    public int $attempts = 0;

    public function __construct(private readonly string $debug = '')
    {
        parent::__construct();
    }

    protected function doSend(SentMessage $message): void
    {
        $this->attempts++;

        // Точно така Symfony описва грешен ключ: с потребителското име вътре.
        $error = new TransportException('Failed to authenticate on SMTP server with username "tainiya-klyuch" using the following authenticators: "LOGIN".');
        $error->appendDebug($this->debug);

        throw $error;
    }

    public function __toString(): string
    {
        return 'refusing-test://';
    }
}

function bulkMailerRefusing(string $debug = ''): RefusingTestTransport
{
    $transport = new RefusingTestTransport($debug);

    Mail::extend('refusing-test', fn () => $transport);
    config(['mail.mailers.bulk-test' => ['transport' => 'refusing-test', 'username' => 'tainiya-klyuch']]);

    return $transport;
}

/** @return Collection<int, SentMessage> */
function bulkMailerDelivered(string $mailer): Collection
{
    return Mail::mailer($mailer)->getSymfonyTransport()->messages();
}

function bulkMailerUsedToday(string $mailer, int $sent): void
{
    MailDailyUsage::query()->updateOrCreate(
        ['day' => CarbonImmutable::now('UTC')->toDateString(), 'mailer' => $mailer],
        ['sent' => $sent],
    );
}

beforeEach(function () {
    config([
        'mail.mailers.bulk-test' => ['transport' => 'array'],
        'mail.bulk_mailer' => 'bulk-test',
        'mail.bulk_daily_cap' => 200,
        'mail.daily_cap' => 100,
        'mail.bulk_reserve' => 40,
        // Писмото за звука на играта е най-простата масова вълна за тестове.
        'features.game' => true,
        'game.race_version' => 2,
    ]);

    test()->travelTo(CarbonImmutable::parse('2026-12-30 08:00', 'UTC'));
});

it('праща масовите писма през тяхната поща и не пипа мястото на паролите', function () {
    User::factory()->count(3)->create();

    $this->artisan('padok:announce-game-engine')->assertSuccessful();
    Mail::to('parola@example.bg')->send(new GameEngineUpdateMail);

    $quota = app(MailQuota::class);

    expect(bulkMailerDelivered('bulk-test'))->toHaveCount(3)
        ->and(bulkMailerDelivered('array'))->toHaveCount(1)
        ->and($quota->sentToday('bulk-test'))->toBe(3)
        ->and($quota->sentToday())->toBe(1)
        ->and($quota->bulkAllowanceLeft('bulk-test'))->toBe(197);
});

it('напълни ли се масовата поща, минава през обичайната до резерва, а останалото чака утре', function () {
    bulkMailerUsedToday('bulk-test', 199); // място за 1
    bulkMailerUsedToday('array', 58);      // 100 − 40 резерв = 60, място за 2
    $users = User::factory()->count(5)->create();

    $this->artisan('padok:announce-game-engine')
        ->expectsOutputToContain('Отложени заради дневния лимит на пощата: 2')
        ->assertSuccessful();

    expect(bulkMailerDelivered('bulk-test'))->toHaveCount(1)
        ->and(bulkMailerDelivered('array'))->toHaveCount(2)
        ->and(DeferredMail::query()->pending()->count())->toBe(2);

    $this->travelTo(CarbonImmutable::parse('2026-12-31 08:00', 'UTC'));
    $this->artisan('padok:send-mail-backlog')->expectsOutputToContain('пратени 2')->assertSuccessful();

    $everyone = bulkMailerDelivered('bulk-test')->concat(bulkMailerDelivered('array'))
        ->map(fn (SentMessage $sent): string => $sent->getEnvelope()->getRecipients()[0]->getAddress());

    expect($everyone->sort()->values()->all())->toBe($users->pluck('email')->sort()->values()->all());
});

it('откаже ли масовата поща, никой не остава без писмо, а след три отказа тя не се пробва повече', function () {
    $transport = bulkMailerRefusing();
    Log::spy();
    User::factory()->count(5)->create();

    $this->artisan('padok:announce-game-engine')
        ->doesntExpectOutputToContain('Неуспешни')
        ->expectsOutputToContain('Изпратени писма: 5')
        ->assertSuccessful();

    expect($transport->attempts)->toBe(3)
        ->and(bulkMailerDelivered('array'))->toHaveCount(5)
        ->and(app(MailQuota::class)->sentToday('bulk-test'))->toBe(0);

    Log::shouldHaveReceived('error')->once();
});

it('отказ на масовата поща при пълна обичайна отлага писмото, вместо да го изгуби', function () {
    bulkMailerRefusing();
    bulkMailerUsedToday('array', 60);
    User::factory()->count(2)->create();

    $this->artisan('padok:announce-game-engine')
        ->doesntExpectOutputToContain('Неуспешни')
        ->expectsOutputToContain('Отложени заради дневния лимит на пощата: 2')
        ->assertSuccessful();

    $this->travelTo(CarbonImmutable::parse('2026-12-31 08:00', 'UTC'));
    bulkMailerUsedToday('array', 60);

    // Четири кръгли часа с повредена поща: писмата не са виновни и остават.
    foreach (range(1, 4) as $hour) {
        app()->forgetScopedInstances();
        $this->artisan('padok:send-mail-backlog')->assertSuccessful();
    }

    expect(DeferredMail::query()->pending()->count())->toBe(2)
        ->and(DeferredMail::query()->max('attempts'))->toBe(0);
});

it('прекъсне ли връзката, след като сървърът е поел писмото, не го праща втори път', function () {
    $transport = bulkMailerRefusing("[2026-12-30T08:00:00.000000+00:00] > DATA\n[2026-12-30T08:00:00.100000+00:00] < 354 Go ahead\r\n");
    User::factory()->count(4)->create();

    $this->artisan('padok:announce-game-engine')
        ->expectsOutputToContain('Изпратени писма: 4')
        ->assertSuccessful();

    expect($transport->attempts)->toBe(4)
        ->and(bulkMailerDelivered('array'))->toHaveCount(0)
        ->and(DeferredMail::query()->count())->toBe(0);
});

it('не пише ключа за вход нито в лога, нито в базата', function () {
    bulkMailerRefusing();
    bulkMailerUsedToday('array', 60);
    $logged = collect();
    Log::listen(fn ($entry) => $logged->push($entry->message));
    User::factory()->create();

    $this->artisan('padok:announce-game-engine')->assertSuccessful();

    $this->travelTo(CarbonImmutable::parse('2026-12-31 08:00', 'UTC'));
    config(['mail.default' => 'bulk-test', 'mail.bulk_mailer' => null]);
    $this->artisan('padok:send-mail-backlog')->assertSuccessful();

    expect($logged->implode("\n"))->toContain('username "***"')->not->toContain('tainiya-klyuch')
        ->and(DeferredMail::query()->sole()->last_error)->toContain('username "***"')->not->toContain('tainiya-klyuch');
});

it('писмо, което и двете пощи отказват, е провал, а не чакащо', function () {
    bulkMailerRefusing();
    config(['mail.default' => 'also-refusing', 'mail.mailers.also-refusing' => ['transport' => 'refusing-test']]);
    User::factory()->create();

    $this->artisan('padok:announce-game-engine')
        ->expectsOutputToContain('Неуспешни: 1')
        ->assertSuccessful();

    expect(DeferredMail::query()->count())->toBe(0);
});

it('без отделна поща всичко върви през обичайната', function () {
    config(['mail.bulk_mailer' => null]);
    User::factory()->count(2)->create();

    $this->artisan('padok:announce-game-engine')->assertSuccessful();

    expect(bulkMailerDelivered('array'))->toHaveCount(2)
        ->and(app(MailQuota::class)->bulkAllowanceLeft())->toBe(58);
});

it('помни отказите само в рамките на един пуск', function () {
    expect(app(BulkMailer::class))->toBe(app(BulkMailer::class));

    $before = app(BulkMailer::class);
    app()->forgetScopedInstances();

    expect(app(BulkMailer::class))->not->toBe($before);
});

it('през Mailjet писмото иска следенето да е спряно и пази отписването с един клик', function () {
    config(['mail.mailers.mailjet.transport' => 'array', 'mail.bulk_mailer' => 'mailjet']);

    app(BulkMailer::class)->send('chitatel@example.bg', new GameEngineUpdateMail(userUnsubscribeUrl: 'https://padok.bg/otpisvane/1'));
    Mail::to('chitatel@example.bg')->send(new GameEngineUpdateMail);

    $headers = bulkMailerDelivered('mailjet')->sole()->getOriginalMessage()->getHeaders();

    expect($headers->get('X-Mailjet-TrackOpen')?->getBodyAsString())->toBe('0')
        ->and($headers->get('X-Mailjet-TrackClick')?->getBodyAsString())->toBe('0')
        ->and($headers->get('List-Unsubscribe')?->getBodyAsString())->toBe('<https://padok.bg/otpisvane/1>')
        ->and($headers->get('List-Unsubscribe-Post')?->getBodyAsString())->toBe('List-Unsubscribe=One-Click')
        ->and(bulkMailerDelivered('array')->sole()->getOriginalMessage()->getHeaders()->has('X-Mailjet-TrackOpen'))->toBeFalse();
});

it('Mailjet е по SMTP и не праща ключовете без криптиране', function () {
    $transport = Mail::mailer('mailjet')->getSymfonyTransport();

    expect((string) $transport)->toBe('smtp://in-v3.mailjet.com:587')
        ->and($transport->isTlsRequired())->toBeTrue()
        ->and($transport->getStream()->getTimeout())->toBe(15.0);
});

it('дневният отчет сравнява вълните с мястото в двете пощи', function () {
    $quota = app(MailQuota::class);

    expect($quota->dailyCapacity())->toBe(260); // 200 + (100 − 40)

    config(['mail.bulk_mailer' => null]);
    expect($quota->dailyCapacity())->toBe(100);

    config(['mail.bulk_mailer' => 'bulk-test', 'mail.bulk_daily_cap' => 0]);
    expect($quota->dailyCapacity())->toBe(0);
});
