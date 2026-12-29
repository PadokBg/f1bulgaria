<?php

declare(strict_types=1);

use App\Mail\DailyActivityMail;
use App\Mail\GameEngineUpdateMail;
use App\Models\DeferredMail;
use App\Models\MailDailyUsage;
use App\Models\NewsletterSubscriber;
use App\Models\Prediction;
use App\Models\QuizQuestion;
use App\Models\Race;
use App\Models\Result;
use App\Models\Season;
use App\Models\User;
use App\Services\Mail\MailBacklog;
use App\Services\Mail\MailQuota;
use App\Services\Telegram\TelegramClient;
use Carbon\CarbonImmutable;
use Illuminate\Console\Scheduling\Event;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Resend\Exceptions\ErrorException as ResendErrorException;
use Symfony\Component\Mailer\Exception\TransportException;
use Symfony\Component\Mailer\SentMessage;
use Symfony\Component\Mailer\Transport\AbstractTransport;

/*
 * Безплатният план на Resend приема 100 писма на ден (броени по UTC), а над
 * тях отказва и не ги праща по-късно. Масово писмо над лимита трябва да
 * изчака следващия ден, а не да изчезне, и никой да не го получи два пъти.
 */

/** Приема $limit писма и после отказва така, както Resend при изчерпан лимит. */
final class QuotaLimitedTestTransport extends AbstractTransport
{
    /** @var list<string> */
    public array $accepted = [];

    public int $attempts = 0;

    public function __construct(private readonly int $limit, private readonly string $errorName)
    {
        parent::__construct();
    }

    protected function doSend(SentMessage $message): void
    {
        $this->attempts++;

        if (count($this->accepted) >= $this->limit) {
            $quota = $this->errorName === 'daily_quota_exceeded';

            $error = new ResendErrorException([
                'statusCode' => $quota ? 429 : 422,
                'name' => $this->errorName,
                'message' => $quota ? 'You have reached your daily email sending quota.' : 'Invalid `from` field.',
            ]);

            // Точно така я обвива ResendTransport на Laravel.
            throw new TransportException("Request to Resend API failed. Reason: {$error->getMessage()}.", 0, $error);
        }

        $this->accepted[] = $message->getEnvelope()->getRecipients()[0]->getAddress();
    }

    public function __toString(): string
    {
        return 'quota-test://';
    }
}

function quotaTestTransport(int $limit, string $errorName = 'daily_quota_exceeded'): QuotaLimitedTestTransport
{
    $transport = new QuotaLimitedTestTransport($limit, $errorName);

    Mail::extend('quota-test', fn () => $transport);
    config(['mail.mailers.quota-test' => ['transport' => 'quota-test'], 'mail.default' => 'quota-test']);

    return $transport;
}

/**
 * Адресите от писмата, които тестовият array транспорт е приел.
 *
 * @return Collection<int, string>
 */
function quotaTestDelivered(): Collection
{
    return Mail::mailer('array')->getSymfonyTransport()->messages()
        ->map(fn (SentMessage $sent): string => $sent->getEnvelope()->getRecipients()[0]->getAddress());
}

function quotaTestUsedToday(int $sent): void
{
    MailDailyUsage::query()->updateOrCreate(
        ['day' => CarbonImmutable::now('UTC')->toDateString(), 'mailer' => config('mail.default')],
        ['sent' => $sent],
    );
}

function quotaTestTravel(string $utc): void
{
    test()->travelTo(CarbonImmutable::parse($utc, 'UTC'));
}

beforeEach(function () {
    config([
        'mail.daily_cap' => 100,
        'mail.bulk_reserve' => 10,
        // Писмото за звука на играта е най-простата масова вълна за тестове.
        'features.game' => true,
        'game.race_version' => 2,
    ]);

    // Неделя, 21:30 софийско: часът на последния рекап за сезона.
    quotaTestTravel('2026-12-06 19:30');
});

it('брои всеки получател на всяко пратено писмо, и масово, и единично', function () {
    Mail::to('edno@example.bg')->cc('dve@example.bg')->send(new GameEngineUpdateMail);

    expect(app(MailQuota::class)->sentToday())->toBe(2);
});

it('праща масовото писмо до лимита, а останалите отлага за 09:00 на следващия ден', function () {
    quotaTestUsedToday(87); // 100 − 10 резерв = 90 за масовите, остава място за 3
    User::factory()->count(5)->create();

    $this->artisan('padok:announce-game-engine')
        ->expectsOutputToContain('Отложени заради дневния лимит на пощата: 2')
        ->assertSuccessful();

    $deferred = DeferredMail::query()->first();

    expect(quotaTestDelivered())->toHaveCount(3)
        ->and(DeferredMail::query()->pending()->count())->toBe(2)
        ->and($deferred->campaign)->toBe('GameEngineUpdateMail')
        // Понеделник 09:00 софийско = 07:00 UTC, тоест в следващия ден на доставчика.
        ->and($deferred->not_before->toDateTimeString())->toBe('2026-12-07 07:00:00');
});

it('на другия ден отложените тръгват и никой не получава писмото два пъти', function () {
    quotaTestUsedToday(87);
    $users = User::factory()->count(5)->create();

    $this->artisan('padok:announce-game-engine')->assertSuccessful();

    quotaTestTravel('2026-12-07 08:10'); // понеделник, 10:10 софийско

    $this->artisan('padok:send-mail-backlog')
        ->expectsOutputToContain('пратени 2')
        ->assertSuccessful();

    $delivered = quotaTestDelivered();

    expect($delivered)->toHaveCount(5)
        ->and($delivered->sort()->values()->all())->toBe($users->pluck('email')->sort()->values()->all())
        ->and(DeferredMail::query()->pending()->count())->toBe(0)
        ->and(DeferredMail::query()->whereNotNull('payload')->count())->toBe(0);
});

it('при отказ на доставчика заради лимита отлага останалите, без да ги пробва', function () {
    $transport = quotaTestTransport(limit: 2);
    User::factory()->count(5)->create();

    $this->artisan('padok:announce-game-engine')
        ->expectsOutputToContain('Отложени заради дневния лимит на пощата: 3')
        ->doesntExpectOutputToContain('Неуспешни')
        ->assertSuccessful();

    expect($transport->accepted)->toHaveCount(2)
        // Третото е отказано; четвъртото и петото изобщо не стигат до доставчика.
        ->and($transport->attempts)->toBe(3)
        ->and(MailDailyUsage::query()->sole()->exhausted_at)->not->toBeNull()
        ->and(DeferredMail::query()->pending()->count())->toBe(3);
});

it('друга грешка на доставчика си остава грешка и не се отлага', function () {
    quotaTestTransport(limit: 0, errorName: 'invalid_from_address');
    User::factory()->count(2)->create();

    $this->artisan('padok:announce-game-engine')
        ->expectsOutputToContain('Неуспешни: 2')
        ->assertSuccessful();

    expect(DeferredMail::query()->count())->toBe(0)
        ->and(app(MailQuota::class)->bulkAllowanceLeft())->toBe(90);
});

it('без дневен таван (платен план) нищо не се отлага', function () {
    config(['mail.daily_cap' => 0]);
    quotaTestUsedToday(500);
    User::factory()->count(3)->create();

    $this->artisan('padok:announce-game-engine')->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(3)
        ->and(DeferredMail::query()->count())->toBe(0);
});

it('отложените тръгват само между 9 и 21 ч. софийско, освен при ръчно пускане', function () {
    quotaTestUsedToday(90);
    User::factory()->create();
    $this->artisan('padok:announce-game-engine')->assertSuccessful();

    quotaTestTravel('2026-12-07 06:30'); // понеделник, 08:30 софийско: още е рано

    $this->artisan('padok:send-mail-backlog')
        ->expectsOutputToContain('Извън прозореца')
        ->assertSuccessful();

    quotaTestTravel('2026-12-07 20:30'); // понеделник, 22:30 софийско: вече е късно

    $this->artisan('padok:send-mail-backlog')
        ->expectsOutputToContain('Извън прозореца')
        ->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(0);

    $this->artisan('padok:send-mail-backlog', ['--any-hour' => true])->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(1);
});

it('не праща отложено писмо на човек, спрял имейлите, докато е чакало', function () {
    quotaTestUsedToday(90);
    $user = User::factory()->create();
    $this->artisan('padok:announce-game-engine')->assertSuccessful();

    $user->forceFill(['email_opt_out_at' => now()])->save();

    quotaTestTravel('2026-12-07 08:10');
    $this->artisan('padok:send-mail-backlog')->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(0)
        ->and(DeferredMail::query()->sole()->drop_reason)->toBe(DeferredMail::DROP_UNSUBSCRIBED);
});

it('отписан междувременно абонат не получава писмото, а адрес без абонамент го получава', function () {
    $backlog = app(MailBacklog::class);
    $subscriber = NewsletterSubscriber::create(['email' => 'abonat@example.bg', 'unsubscribe_token' => str_repeat('t', 48)]);

    $backlog->defer('abonat@example.bg', new GameEngineUpdateMail(unsubscribeToken: $subscriber->unsubscribe_token));
    $backlog->defer('admin@example.bg', new GameEngineUpdateMail);

    $subscriber->update(['unsubscribed_at' => now()]);

    quotaTestTravel('2026-12-07 08:10');
    $this->artisan('padok:send-mail-backlog')->assertSuccessful();

    expect(quotaTestDelivered()->all())->toBe(['admin@example.bg']);
});

it('не отлага писмо, което утре вече е безсмислено, и изоставя изтеклото по пътя', function () {
    $backlog = app(MailBacklog::class);
    $user = User::factory()->create();

    // Срокът изтича след час: утре такова писмо е безсмислено.
    expect($backlog->defer($user, new GameEngineUpdateMail, now()->addHour()))->toBeFalse()
        ->and(DeferredMail::query()->count())->toBe(0);

    // Срок след два дни: отлага се, но ако изтече, преди да тръгне, отпада.
    expect($backlog->defer($user, new GameEngineUpdateMail, now()->addDays(2)))->toBeTrue();

    quotaTestTravel('2026-12-09 08:10');
    $this->artisan('padok:send-mail-backlog')->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(0)
        ->and(DeferredMail::query()->sole()->drop_reason)->toBe(DeferredMail::DROP_EXPIRED);
});

it('срок, подаден в софийско време, се пази като същия момент в UTC', function () {
    $user = User::factory()->create();
    $deadline = CarbonImmutable::parse('2026-12-09 18:00', 'Europe/Sofia');

    app(MailBacklog::class)->defer($user, new GameEngineUpdateMail, $deadline);

    expect(DeferredMail::query()->sole()->expires_at->toDateTimeString())->toBe('2026-12-09 16:00:00');
});

it('спира, щом лимитът за деня свърши, и продължава на другия ден', function () {
    quotaTestUsedToday(90);
    User::factory()->count(3)->create();
    $this->artisan('padok:announce-game-engine')->assertSuccessful();

    quotaTestTravel('2026-12-07 08:10');
    quotaTestUsedToday(89); // други писма днес са взели почти всичко: място за 1

    $this->artisan('padok:send-mail-backlog')
        ->expectsOutputToContain('чакат още 2')
        ->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(1);

    quotaTestTravel('2026-12-08 08:10');
    $this->artisan('padok:send-mail-backlog')
        ->expectsOutputToContain('чакат още 0')
        ->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(3);
});

it('отказ на доставчика при отложените ги оставя за утре, без да ги брои за грешка', function () {
    quotaTestUsedToday(90);
    User::factory()->count(2)->create();
    $this->artisan('padok:announce-game-engine')->assertSuccessful();

    quotaTestTravel('2026-12-07 08:10');
    $transport = quotaTestTransport(limit: 0);

    $this->artisan('padok:send-mail-backlog')
        ->expectsOutputToContain('чакат още 2')
        ->assertSuccessful();

    expect($transport->attempts)->toBe(1)
        ->and(DeferredMail::query()->pending()->where('attempts', 0)->count())->toBe(2);
});

it('рекап и куиз в една сутрин: вторият взима остатъка, другото тръгва на следващия ден', function () {
    config(['features.quiz' => true]);
    $this->mock(TelegramClient::class, function ($mock) {
        $mock->shouldReceive('hasCredentials')->andReturn(true);
        $mock->shouldReceive('send')->andReturn(1);
    });

    $season = Season::factory()->create(['is_current' => true]);
    $race = Race::factory()->create(['season_id' => $season->id, 'race_datetime_utc' => now()->subHours(6)]);
    Result::factory()->create(['race_id' => $race->id, 'position' => 1]);
    QuizQuestion::factory()->count(5)->create();
    User::factory()->count(60)->create();

    quotaTestTravel('2026-12-07 07:00'); // понеделник, 09:00 софийско: и двете тръгват

    $this->artisan('f1:weekly-digest')->assertSuccessful();
    $this->artisan('padok:quiz-monday')
        ->expectsOutputToContain('Отложени заради дневния лимит на пощата: 30')
        ->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(90)
        ->and(DeferredMail::query()->pending()->where('campaign', 'QuizWeeklyMail')->count())->toBe(30);

    quotaTestTravel('2026-12-08 08:10'); // вторник, 10:10 софийско
    $this->artisan('padok:send-mail-backlog')->assertSuccessful();

    $perRecipient = quotaTestDelivered()->countBy();

    // Всеки от 60-те: точно един рекап и точно един куиз.
    expect($perRecipient)->toHaveCount(60)
        ->and($perRecipient->unique()->values()->all())->toBe([2])
        ->and(DeferredMail::query()->pending()->count())->toBe(0);
});

it('дневният отчет вижда отложени писма, които чакат повече от ден', function () {
    quotaTestUsedToday(90);
    User::factory()->create();
    $this->artisan('padok:announce-game-engine')->assertSuccessful();

    quotaTestTravel('2026-12-09 21:50'); // сряда вечер; писмото е било за понеделник 09:00

    config(['app.admin_report_email' => 'admin@padok.bg']);
    Mail::fake();
    $this->artisan('report:daily-activity')->assertSuccessful();

    Mail::assertSent(DailyActivityMail::class, function (DailyActivityMail $mail): bool {
        $health = $mail->stats['health']['mail'];

        return $health['deferred_pending'] === 1
            && collect($health['problems'])->pluck('label')->contains('отложените писма');
    });
});

it('след отказ на доставчика не пробва останалите и без таван в настройките', function () {
    config(['mail.daily_cap' => 0]); // платен план, но месечният му лимит е свършил
    $transport = quotaTestTransport(limit: 1, errorName: 'monthly_quota_exceeded');
    User::factory()->count(4)->create();

    $this->artisan('padok:announce-game-engine')
        ->expectsOutputToContain('Отложени заради дневния лимит на пощата: 3')
        ->assertSuccessful();

    // Едно прието, едно отказано, другите две изобщо не стигат до доставчика.
    expect($transport->attempts)->toBe(2)
        ->and(DeferredMail::query()->pending()->count())->toBe(3);
});

it('ако броячът не се чете (deploy преди миграцията), вълната тръгва както преди', function () {
    Schema::drop('deferred_mails');
    Schema::drop('mail_daily_usages');
    User::factory()->count(3)->create();

    $this->artisan('padok:announce-game-engine')
        ->doesntExpectOutputToContain('Неуспешни')
        ->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(3);
});

it('подсещането за прогноза не се отлага: над лимита отпада', function () {
    $season = Season::factory()->create(['is_current' => true]);
    Race::factory()->create([
        'season_id' => $season->id,
        // Заключването е утре в 15:25 софийско, след часа, в който тръгват
        // отложените. И пак не бива да се отлага.
        'qualifying_datetime_utc' => now()->addHours(18),
        'race_datetime_utc' => now()->addHours(42),
    ]);
    User::factory()->count(2)->create();
    quotaTestUsedToday(90);

    $this->artisan('f1:prediction-reminder')
        ->expectsOutputToContain('утре вече нямат смисъл: 2')
        ->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(0)
        ->and(DeferredMail::query()->count())->toBe(0);
});

it('отложеното preview изтича със заключването на прогнозите, а не със старта', function () {
    $season = Season::factory()->create(['is_current' => true]);
    Race::factory()->create([
        'season_id' => $season->id,
        'qualifying_datetime_utc' => now()->addDays(2),
        'race_datetime_utc' => now()->addDays(3),
    ]);
    User::factory()->create();
    quotaTestUsedToday(90);

    $this->artisan('f1:race-preview')->assertSuccessful();

    // Квалификацията е във вторник 19:30 UTC, заключването е 5 минути преди нея.
    expect(DeferredMail::query()->sole()->expires_at->toDateTimeString())->toBe('2026-12-08 19:25:00');
});

it('два пуска на отложените наведнъж не пращат едно и също писмо два пъти', function () {
    quotaTestUsedToday(90);
    User::factory()->create();
    $this->artisan('padok:announce-game-engine')->assertSuccessful();

    quotaTestTravel('2026-12-07 07:00');
    $running = Cache::lock('padok:send-mail-backlog', 60);
    $running->get();

    $this->artisan('padok:send-mail-backlog')
        ->expectsOutputToContain('Друг пуск')
        ->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(0);

    $running->release();
    $this->artisan('padok:send-mail-backlog')->assertSuccessful();

    expect(quotaTestDelivered())->toHaveCount(1);
});

it('в 09:00 кронът пуска отложените преди сутрешните вълни', function () {
    $events = collect(app(Schedule::class)->events());
    $position = fn (string $command): int|false => $events->search(
        fn (Event $event): bool => str_contains((string) $event->command, $command),
    );

    expect($position('padok:send-mail-backlog'))->not->toBeFalse()
        ->and($events[$position('padok:send-mail-backlog')]->expression)->toBe('0 * * * *')
        ->and($position('padok:send-mail-backlog'))->toBeLessThan($position('f1:race-preview'))
        ->and($position('padok:send-mail-backlog'))->toBeLessThan($position('padok:quiz-monday'));
});

it('рекап, отложен в неделя вечер, тръгва в 09:00 преди куиза, а куизът взима остатъка', function () {
    config(['features.quiz' => true]);
    $this->mock(TelegramClient::class, function ($mock) {
        $mock->shouldReceive('hasCredentials')->andReturn(true);
        $mock->shouldReceive('send')->andReturn(1);
    });

    // Неделя 21:00 софийско: „на живо“ сутринта е взело 82 от днешните 100.
    quotaTestTravel('2026-12-06 19:00');
    quotaTestUsedToday(82);

    $season = Season::factory()->create(['is_current' => true]);
    $race = Race::factory()->create(['season_id' => $season->id, 'race_datetime_utc' => now()->subHours(6)]);
    Result::factory()->create(['race_id' => $race->id, 'position' => 1]);
    QuizQuestion::factory()->count(5)->create();
    $users = User::factory()->count(80)->create();

    // Прогнози, за да носи рекапът класиране с вложени потребители: най-тежкото
    // писмо за сериализиране.
    $users->take(3)->each(fn (User $user) => Prediction::factory()->create([
        'user_id' => $user->id,
        'race_id' => $race->id,
    ]));

    $this->artisan('f1:weekly-digest')
        ->expectsOutputToContain('Отложени заради дневния лимит на пощата: 72')
        ->assertSuccessful();

    quotaTestTravel('2026-12-07 07:00'); // понеделник, 09:00 софийско, в реда на крона

    $this->artisan('padok:send-mail-backlog')
        ->expectsOutputToContain('пратени 72, отпаднали 0')
        ->assertSuccessful();

    $this->artisan('padok:quiz-monday')
        ->expectsOutputToContain('Отложени заради дневния лимит на пощата: 62')
        ->assertSuccessful();

    expect(DeferredMail::query()->where('campaign', 'WeeklyDigestMail')->whereNotNull('sent_at')->count())->toBe(72)
        ->and(DeferredMail::query()->pending()->where('campaign', 'QuizWeeklyMail')->count())->toBe(62);

    quotaTestTravel('2026-12-08 07:00'); // вторник, 09:00 софийско
    $this->artisan('padok:send-mail-backlog')->assertSuccessful();

    $perRecipient = quotaTestDelivered()->countBy();

    // Всеки от 80-те: точно един рекап и точно един куиз, нищо изгубено.
    expect($perRecipient)->toHaveCount(80)
        ->and($perRecipient->unique()->values()->all())->toBe([2])
        ->and(DeferredMail::query()->whereNotNull('dropped_at')->count())->toBe(0)
        ->and(DeferredMail::query()->pending()->count())->toBe(0);
});
