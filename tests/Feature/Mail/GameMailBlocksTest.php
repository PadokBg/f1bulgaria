<?php

declare(strict_types=1);

use App\Mail\RaceWeekendPreviewMail;
use App\Mail\WeeklyDigestMail;
use App\Models\GameLapRecord;
use App\Models\GameRaceRecord;
use App\Models\NewsletterSubscriber;
use App\Models\Prediction;
use App\Models\Race;
use App\Models\Result;
use App\Models\Season;
use App\Models\User;
use App\Services\Game\GameWeekPromo;
use App\Services\Game\WeekTrackResolver;
use App\Services\Newsletter\GameMailBlocks;
use App\Support\LapTime;
use Illuminate\Support\Facades\Exceptions;
use Illuminate\Support\Facades\Mail;
use Mockery\MockInterface;

/**
 * The game rides inside the regular mails (growth plan §5): one line in the
 * Friday preview, a results block in the digest. Zero new mail types, so the
 * audience — and its opt-outs — is exactly the one the host mail already has.
 */
beforeEach(function () {
    config(['features.game' => true, 'game.promo.desktop_hint' => true]);

    $this->season = Season::factory()->create(['is_current' => true, 'year' => 2026]);
});

/** A round on a real game track, the way Jolpica stores it on production. */
function gameMailRace(Season $season, string $jolpicaId, array $attributes = []): Race
{
    return Race::factory()->create([
        'season_id' => $season->id,
        'jolpica_id' => $jolpicaId,
        'circuit' => ['baku' => 'Baku City Circuit', 'marina_bay' => 'Marina Bay Street Circuit', 'madring' => 'Madring'][$jolpicaId] ?? 'Some Circuit',
        ...$attributes,
    ]);
}

/** The target as the copy prints it, straight from the official ghost file. */
function gameMailTarget(string $slug): ?string
{
    $ms = app(GameWeekPromo::class)->targetMs($slug);

    return $ms === null ? null : LapTime::format($ms);
}

function mailButtons(string $html): int
{
    return substr_count($html, 'class="button button-');
}

// ── Friday preview ─────────────────────────────────────────────────────────

it('adds a game line to the Friday preview for a game track, for members and subscribers alike', function () {
    Mail::fake();

    gameMailRace($this->season, 'baku', [
        'race_datetime_utc' => now()->addDays(2),
        'qualifying_datetime_utc' => now()->addDay(),
    ]);
    User::factory()->create(['email' => 'igrach@example.bg']);
    NewsletterSubscriber::create(['email' => 'abonat@example.bg', 'unsubscribe_token' => 'tok-game', 'subscribed_at' => now()]);

    $this->artisan('f1:race-preview')->assertSuccessful();

    $hasGameLine = fn (RaceWeekendPreviewMail $mail): bool => $mail->game !== null
        && $mail->game['track'] === 'Баку'
        && str_contains($mail->game['url'], 'track=baku')
        && str_contains($mail->game['url'], 'utm_source=preview')
        && str_contains($mail->game['url'], 'utm_medium=email')
        && str_contains($mail->game['url'], 'utm_campaign=baku-'.now()->addDays(2)->year)
        && ! str_contains($mail->game['url'], 'src=')
        && $mail->game['before_qualifying'] === true
        && $mail->game['desktop_hint'] === true;

    Mail::assertSent(RaceWeekendPreviewMail::class, fn ($mail) => $mail->hasTo('igrach@example.bg') && $hasGameLine($mail));
    Mail::assertSent(RaceWeekendPreviewMail::class, fn ($mail) => $mail->hasTo('abonat@example.bg') && $hasGameLine($mail));
});

it('renders the game line as an inline link and keeps the prediction the only button', function () {
    $race = gameMailRace($this->season, 'baku', [
        'race_datetime_utc' => now()->addDays(2),
        'qualifying_datetime_utc' => now()->addDay(),
    ]);

    $html = (new RaceWeekendPreviewMail(
        $race,
        [['label' => 'Състезание', 'when' => 'Сб, 26.09 — 14:00 ч.']],
        deadline: 'Пт, 25.09 — 14:55 ч.',
        userUnsubscribeUrl: 'https://padok.bg/newsletter/email-stop/1?signature=abc',
        game: app(GameMailBlocks::class)->preview($race),
    ))->render();

    expect($html)->toContain('Баку е и в играта')
        ->and($html)->toContain('преди квалификацията')
        ->and($html)->toContain('(най-добре на компютър)')
        ->and($html)->toContain('Карай Баку →')
        ->and($html)->toContain('utm_source=preview')
        ->and($html)->toContain('Подай прогноза')
        ->and(mailButtons($html))->toBe(1);

    if (($target = gameMailTarget('baku')) !== null) {
        // strip_tags: the mail's CSS inliner puts a style attribute on <strong>.
        expect(strip_tags($html))->toContain('Целта е да слезеш под '.$target.'.')
            ->and($html)->not->toContain('дух');
    }
});

it('keeps the whole game line in one paragraph, with no line break inside it', function () {
    $race = gameMailRace($this->season, 'baku', [
        'race_datetime_utc' => now()->addDays(2),
        'qualifying_datetime_utc' => now()->addDay(),
    ]);

    $html = (new RaceWeekendPreviewMail($race, [], game: app(GameMailBlocks::class)->preview($race)))->render();

    // Some mail clients glue words across a "\n" inside <p> (see MailSoftWrapTest).
    preg_match('/<p[^>]*>[^<]*🎮.*?<\/p>/su', $html, $paragraph);

    expect($paragraph)->not->toBeEmpty()
        ->and($paragraph[0])->not->toContain("\n")
        ->and($paragraph[0])->toContain('Карай Баку');
});

it('says the first valid time is still free only while nobody has one', function (bool $hasRecord) {
    $race = gameMailRace($this->season, 'baku', ['race_datetime_utc' => now()->addDays(2)]);

    if ($hasRecord) {
        GameLapRecord::factory()->create(['track_slug' => 'baku', 'lap_ms' => 171204]);
    }

    $line = app(GameMailBlocks::class)->preview($race);
    $html = (new RaceWeekendPreviewMail($race, [], game: $line))->render();

    expect($line['first_time_free'])->toBe(! $hasRecord)
        ->and(str_contains($html, 'Първото валидно време на пистата още е свободно'))->toBe(! $hasRecord);
})->with(['empty track' => false, 'track with a time' => true]);

it('says "before the start" once qualifying is over', function () {
    $race = gameMailRace($this->season, 'baku', [
        'race_datetime_utc' => now()->addHours(20),
        'qualifying_datetime_utc' => now()->subHours(4),
    ]);

    $html = (new RaceWeekendPreviewMail($race, [], game: app(GameMailBlocks::class)->preview($race)))->render();

    expect($html)->toContain('преди старта')
        ->and($html)->not->toContain('преди квалификацията');
});

it('drops the desktop hint once the phone fix is verified', function () {
    config(['game.promo.desktop_hint' => false]);
    $race = gameMailRace($this->season, 'baku', ['race_datetime_utc' => now()->addDays(2)]);

    $html = (new RaceWeekendPreviewMail($race, [], game: app(GameMailBlocks::class)->preview($race)))->render();

    expect($html)->toContain('Баку е и в играта')
        ->and($html)->not->toContain('компютър');
});

it('has no game line for a track the game does not have, or when the game is off', function (string $jolpicaId, bool $gameOn) {
    config(['features.game' => $gameOn]);
    $race = gameMailRace($this->season, $jolpicaId, ['race_datetime_utc' => now()->addDays(2)]);

    $line = app(GameMailBlocks::class)->preview($race);
    $html = (new RaceWeekendPreviewMail($race, [], game: $line))->render();

    expect($line)->toBeNull()
        ->and($html)->not->toContain('играта')
        ->and($html)->not->toContain('/game');
})->with([
    'Madrid is not in the game' => ['madring', true],
    'game switched off' => ['baku', false],
]);

it('sends nothing to a member who stopped the mails — the line rides only in mails they already get', function () {
    Mail::fake();

    gameMailRace($this->season, 'baku', ['race_datetime_utc' => now()->addDays(2)]);
    User::factory()->create(['email' => 'aktiven@example.bg']);
    User::factory()->create(['email' => 'otpisan@example.bg', 'email_opt_out_at' => now()->subDay()]);

    $this->artisan('f1:race-preview')->assertSuccessful();

    Mail::assertSent(RaceWeekendPreviewMail::class, fn ($mail) => $mail->hasTo('aktiven@example.bg') && $mail->game !== null);
    Mail::assertNotSent(RaceWeekendPreviewMail::class, fn ($mail) => $mail->hasTo('otpisan@example.bg'));
    Mail::assertSentCount(1);
});

// ── Weekly digest ──────────────────────────────────────────────────────────

/**
 * Baku just finished (results in), Singapore is next — the real 2026 order.
 *
 * @return array{0: Race, 1: Race}
 */
function bakuDigestWeekend(Season $season): array
{
    $baku = gameMailRace($season, 'baku', [
        'race_datetime_utc' => now()->subHours(5),
        'qualifying_datetime_utc' => now()->subDay(),
    ]);
    Result::factory()->create(['race_id' => $baku->id, 'position' => 1]);

    $singapore = gameMailRace($season, 'marina_bay', [
        'race_datetime_utc' => now()->addDays(14),
        'qualifying_datetime_utc' => now()->addDays(13),
    ]);

    return [$baku, $singapore];
}

function weeklyLap(string $name, int $lapMs, ?DateTimeInterface $at = null): User
{
    $user = User::factory()->create(['name' => $name]);
    GameLapRecord::factory()->create([
        'user_id' => $user->id,
        'track_slug' => 'baku',
        'lap_ms' => $lapMs,
        'created_at' => $at ?? now()->subHours(2),
    ]);

    return $user;
}

it('puts the weekly top 3 in short names, the best race, your own line and the next track into the digest', function () {
    Mail::fake();
    bakuDigestWeekend($this->season);

    weeklyLap('Иван Петров', 150000);
    weeklyLap('Мария Георгиева', 155000);
    weeklyLap('Петър Димитров Стоянов', 160000);
    $fourth = weeklyLap('Георги Иванов', 170000);
    // Faster, but driven before the week opened (Thursday before the race).
    weeklyLap('Стоян Старев', 140000, now()->subDays(8));

    $racer = User::factory()->create(['name' => 'Елена Колева']);
    GameRaceRecord::factory()->create(['user_id' => $racer->id, 'track_slug' => 'baku', 'total_ms' => 492345]);

    NewsletterSubscriber::create(['email' => 'abonat@example.bg', 'unsubscribe_token' => 'tok-dig', 'subscribed_at' => now()]);

    $this->artisan('f1:weekly-digest', ['--any-hour' => true])->assertSuccessful();

    Mail::assertSent(WeeklyDigestMail::class, function (WeeklyDigestMail $mail) use ($fourth) {
        if (! $mail->hasTo($fourth->email)) {
            return false;
        }

        $html = $mail->render();

        return array_column($mail->game['top'], 'name') === ['Иван П.', 'Мария Г.', 'Петър С.']
            && $mail->game['top'][0]['lap'] === '2:30.000'
            && $mail->game['you'] === ['lap' => '2:50.000', 'position' => 4, 'of' => 4]
            && $mail->game['race_winner'] === ['name' => 'Елена К.', 'total' => '8:12.345', 'level' => 'champion', 'laps' => 3, 'board_label' => 'Шампион, 3 обиколки']
            && $mail->game['next']['track'] === 'Сингапур'
            && str_contains($mail->game['next']['url'], 'track=marina_bay')
            && str_contains($mail->game['next']['url'], 'utm_source=digest')
            // The campaign names the send (the recapped Baku round), not the destination.
            && str_contains($mail->game['next']['url'], 'utm_campaign=baku-'.now()->subHours(5)->year)
            && ! array_key_exists('standings', $mail->game)
            && str_contains($html, 'Играта: Баку')
            && str_contains($html, 'Най-бързите обиколки тази седмица')
            && str_contains($html, 'Иван П.')
            && str_contains($html, 'Твоето най-добро тази седмица')
            && str_contains($html, '#4 от 4')
            && str_contains($html, 'Най-доброто състезание тази седмица (Шампион, 3 обиколки срещу 5 съперници)')
            && str_contains($html, 'Следващата писта е')
            && ! str_contains($html, 'Петров')
            && ! str_contains($html, 'Стоянов')
            && ! str_contains($html, 'Колева')
            && ! str_contains($html, 'Стоян')
            && mailButtons($html) === 1;
    });

    // Subscribers without an account get the same block, minus a personal line.
    Mail::assertSent(WeeklyDigestMail::class, function (WeeklyDigestMail $mail) {
        if (! $mail->hasTo('abonat@example.bg')) {
            return false;
        }

        $html = $mail->render();

        return $mail->game['you'] === null
            && count($mail->game['top']) === 3
            && ! str_contains($html, 'Твоето най-добро')
            && ! str_contains($html, 'Петров');
    });
});

it('names the track record holder when nobody drove this week', function () {
    [$baku, $singapore] = bakuDigestWeekend($this->season);
    weeklyLap('Стоян Старев', 140000, now()->subDays(8));

    $block = app(GameMailBlocks::class)->digest($baku, $singapore);
    $html = (new WeeklyDigestMail($baku, [], [], game: app(GameMailBlocks::class)->forRecipient($block, null)))->render();

    expect($block['top'])->toBe([])
        ->and($block['record'])->toBe(['name' => 'Стоян С.', 'lap' => '2:20.000'])
        ->and($block['first_time_free'])->toBeFalse()
        ->and($html)->toContain('Тази седмица няма нови времена в режима „Сам на пистата“')
        ->and($html)->toContain('Рекордът е на')
        ->and($html)->toContain('Стоян С.')
        ->and($html)->not->toContain('Старев');
});

it('says the first valid time is free on a track nobody has driven', function () {
    [$baku, $singapore] = bakuDigestWeekend($this->season);

    $block = app(GameMailBlocks::class)->forRecipient(app(GameMailBlocks::class)->digest($baku, $singapore), null);
    $html = (new WeeklyDigestMail($baku, [], [], game: $block))->render();

    expect($block['first_time_free'])->toBeTrue()
        ->and($block['record'])->toBeNull()
        ->and($html)->toContain('В режима „Сам на пистата“ още няма нито едно време')
        ->and($html)->toContain('първото оглавява класацията')
        ->and($html)->not->toContain('Най-доброто състезание');

    if (($target = gameMailTarget('baku')) !== null) {
        expect(strip_tags($html))->toContain('Целта е да слезеш под '.$target.'.');
    }
});

it('still points to the next game track after a round the game does not have', function () {
    $madrid = gameMailRace($this->season, 'madring', ['race_datetime_utc' => now()->subHours(5)]);
    $baku = gameMailRace($this->season, 'baku', ['race_datetime_utc' => now()->addDays(13)]);

    $block = app(GameMailBlocks::class)->forRecipient(app(GameMailBlocks::class)->digest($madrid, $baku), null);
    $html = (new WeeklyDigestMail($madrid, [], [], game: $block))->render();

    expect($block['track'])->toBeNull()
        ->and($block['next']['track'])->toBe('Баку')
        ->and($html)->toContain('Играта 🎮')
        ->and($html)->toContain('Следващата писта е')
        ->and($html)->not->toContain('Най-бързите');
});

it('has no game block when neither round is in the game, or when the game is off', function () {
    $madrid = gameMailRace($this->season, 'madring', ['race_datetime_utc' => now()->subHours(5)]);
    $other = gameMailRace($this->season, 'somewhere_new', ['race_datetime_utc' => now()->addDays(7)]);
    [$baku, $singapore] = bakuDigestWeekend($this->season);

    expect(app(GameMailBlocks::class)->digest($madrid, $other))->toBeNull()
        ->and(app(GameMailBlocks::class)->forRecipient(null, null))->toBeNull();

    config(['features.game' => false]);

    expect(app(GameMailBlocks::class)->digest($baku, $singapore))->toBeNull();

    $html = (new WeeklyDigestMail($baku, [], []))->render();

    expect($html)->not->toContain('Играта')
        ->and($html)->not->toContain('/game');
});

it('shows short names on the prediction board and lets no member name inject a link', function () {
    Mail::fake();
    [$baku] = bakuDigestWeekend($this->season);

    $predictor = User::factory()->create(['name' => 'Петър Примеров']);
    Prediction::factory()->create(['user_id' => $predictor->id, 'race_id' => $baku->id]);

    // One token, so the short form keeps it whole: on the prediction board
    // and on the game board it would otherwise render as a link to everyone.
    $spammer = weeklyLap('[Печелиш-iPhone](https://evil.example)', 150000);
    Prediction::factory()->create(['user_id' => $spammer->id, 'race_id' => $baku->id]);

    $this->artisan('f1:weekly-digest', ['--any-hour' => true])->assertSuccessful();

    Mail::assertSent(WeeklyDigestMail::class, function (WeeklyDigestMail $mail) use ($predictor) {
        if (! $mail->hasTo($predictor->email)) {
            return false;
        }

        $html = $mail->render();

        return str_contains($html, 'Петър П.')
            && ! str_contains($html, 'Койчев')
            && str_contains($html, 'Печелиш-iPhone')
            && ! str_contains($html, 'evil.example"');
    });
});

it('does not call the track empty when the week only has races', function () {
    [$baku, $singapore] = bakuDigestWeekend($this->season);

    $racer = User::factory()->create(['name' => 'Елена Колева']);
    GameRaceRecord::factory()->create(['user_id' => $racer->id, 'track_slug' => 'baku', 'total_ms' => 492345]);

    $block = app(GameMailBlocks::class)->forRecipient(app(GameMailBlocks::class)->digest($baku, $singapore), null);
    $html = (new WeeklyDigestMail($baku, [], [], game: $block))->render();

    // The solo mode really is empty, and the copy names the mode, so the
    // race line right after it does not contradict it.
    expect($block['top'])->toBe([])
        ->and($block['first_time_free'])->toBeTrue()
        ->and($block['race_winner'])->toBe(['name' => 'Елена К.', 'total' => '8:12.345', 'level' => 'champion', 'laps' => 3, 'board_label' => 'Шампион, 3 обиколки'])
        ->and($html)->toContain('В режима „Сам на пистата“ още няма нито едно време')
        ->and(strip_tags($html))->toContain('Най-доброто състезание тази седмица (Шампион, 3 обиколки срещу 5 съперници): Елена К. — 8:12.345.')
        ->and($html)->not->toContain('Още никой')
        ->and($html)->not->toContain('Колева');
});

it('takes the best race from the hardest board of the week and names that board', function () {
    [$baku, $singapore] = bakuDigestWeekend($this->season);

    // A fast Новак sprint and a slow Пилот sprint this week; a Шампион race
    // the week before, which is no result of this week.
    GameRaceRecord::factory()->board('novak', 1)->create([
        'user_id' => User::factory()->create(['name' => 'Мария Новакова'])->id, 'track_slug' => 'baku', 'total_ms' => 100000,
    ]);
    $pilotSprint = GameRaceRecord::factory()->board('pilot', 1)->create([
        'user_id' => User::factory()->create(['name' => 'Елена Колева'])->id, 'track_slug' => 'baku', 'total_ms' => 125432,
    ]);
    GameRaceRecord::factory()->create([
        'user_id' => User::factory()->create(['name' => 'Стефан Стоянов'])->id, 'track_slug' => 'baku', 'total_ms' => 400000,
        'created_at' => now()->subDays(12),
    ]);

    $block = app(GameMailBlocks::class)->digest($baku, $singapore);

    expect($block['race_winner'])->toBe([
        'name' => 'Елена К.',
        'total' => '2:05.432',
        'level' => 'pilot',
        'laps' => 1,
        'board_label' => 'Пилот, 1 обиколка',
    ]);

    // The mail names the board too (LB-A31): a sprint is never called a 3-lap race.
    $blocks = app(GameMailBlocks::class);
    $html = strip_tags((new WeeklyDigestMail($baku, [], [], game: $blocks->forRecipient($block, null)))->render());

    expect($html)->toContain('Най-доброто състезание тази седмица (Пилот, 1 обиколка срещу 5 съперници): Елена К. — 2:05.432.');

    $pilotSprint->delete();
    $html = strip_tags((new WeeklyDigestMail($baku, [], [], game: $blocks->forRecipient($blocks->digest($baku, $singapore), null)))->render());

    expect($html)->toContain('Най-доброто състезание тази седмица (Новак, 1 обиколка срещу 5 съперници): Мария Н. — 1:40.000.')
        ->and($html)->not->toContain('3 обиколки');
});

it('ranks exactly the week the site board opens for the race', function () {
    [$baku, $singapore] = bakuDigestWeekend($this->season);

    $week = app(WeekTrackResolver::class)->resolve();

    weeklyLap('Вътре Първи', 150000, $week['week_start']->copy());
    weeklyLap('Отвън Втори', 140000, $week['week_start']->copy()->subSecond());

    $block = app(GameMailBlocks::class)->digest($baku, $singapore);

    expect($week['slug'])->toBe('baku')
        ->and($block['players'])->toBe(1)
        ->and($block['top'][0]['name'])->toBe('Вътре П.');
});

it('keeps laps in review out of the digest until they are decided, and pending ones in', function () {
    [$baku, $singapore] = bakuDigestWeekend($this->season);

    $ivan = weeklyLap('Иван Петров', 150000);
    // Still waiting for the replay: no penalty without evidence.
    GameLapRecord::factory()->for(User::factory()->create(['name' => 'Мария Георгиева']))->create([
        'track_slug' => 'baku', 'lap_ms' => 155000, 'verify_status' => 'pending', 'created_at' => now()->subHours(2),
    ]);
    // The week's fastest, flagged as bot-like (W3.8): not in a mail until decided.
    $bot = User::factory()->create(['name' => 'Бот Ботев']);
    GameLapRecord::factory()->for($bot)->inReview('p1_margin')->create([
        'track_slug' => 'baku', 'lap_ms' => 140000, 'created_at' => now()->subHours(2),
    ]);

    $blocks = app(GameMailBlocks::class);
    $block = $blocks->digest($baku, $singapore);
    $html = (new WeeklyDigestMail($baku, [], [], game: $blocks->forRecipient($block, $ivan)))->render();

    expect(array_column($block['top'], 'name'))->toBe(['Иван П.', 'Мария Г.'])
        ->and($block['players'])->toBe(2)
        ->and($blocks->forRecipient($block, $ivan)['you'])->toBe(['lap' => '2:30.000', 'position' => 1, 'of' => 2])
        ->and($blocks->forRecipient($block, $bot)['you'])->toBeNull()
        ->and($html)->toContain('#1 от 2')
        ->and($html)->not->toContain('Бот Б.')
        ->and($html)->not->toContain('2:20.000');
});

it('says nothing about the solo board when the only laps of the week wait in review', function () {
    [$baku, $singapore] = bakuDigestWeekend($this->season);
    weeklyLap('Стоян Старев', 145000, now()->subDays(8));
    GameLapRecord::factory()->inReview()->create(['track_slug' => 'baku', 'lap_ms' => 140000, 'created_at' => now()->subHours(2)]);

    $blocks = app(GameMailBlocks::class);
    $block = $blocks->digest($baku, $singapore);
    $html = (new WeeklyDigestMail($baku, [], [], game: $blocks->forRecipient($block, null)))->render();

    // Neither „no new times this week“ nor „no time yet“: both could turn false.
    expect($block['top'])->toBe([])
        ->and($block['record'])->toBeNull()
        ->and($block['first_time_free'])->toBeFalse()
        ->and($html)->not->toContain('Тази седмица няма нови времена')
        ->and($html)->not->toContain('още няма нито едно време')
        ->and($html)->toContain('Следващата писта е');
});

it('names the record holder of a quiet week only when no lap in review beats them', function (?int $reviewMs, ?array $record) {
    [$baku, $singapore] = bakuDigestWeekend($this->season);
    weeklyLap('Стоян Старев', 145000, now()->subDays(8));

    if ($reviewMs !== null) {
        // Driven before the week, flagged only now: the worker was behind.
        GameLapRecord::factory()->inReview()->create(['track_slug' => 'baku', 'lap_ms' => $reviewMs, 'created_at' => now()->subDays(9)]);
    }

    $block = app(GameMailBlocks::class)->digest($baku, $singapore);

    expect($block['top'])->toBe([])
        ->and($block['record'])->toBe($record)
        ->and($block['first_time_free'])->toBeFalse();
})->with([
    'a faster lap in review' => [140000, null],
    'a slower lap in review' => [150000, ['name' => 'Стоян С.', 'lap' => '2:25.000']],
    'no lap in review' => [null, ['name' => 'Стоян С.', 'lap' => '2:25.000']],
]);

it('does not call a track free whose only time waits in review', function () {
    [$baku, $singapore] = bakuDigestWeekend($this->season);
    GameLapRecord::factory()->inReview()->create(['track_slug' => 'baku', 'lap_ms' => 140000, 'created_at' => now()->subDays(9)]);

    $block = app(GameMailBlocks::class)->digest($baku, $singapore);

    expect($block['record'])->toBeNull()
        ->and($block['first_time_free'])->toBeFalse();
});

it('says how many times of the week wait in review, never whose or how fast (LB-A30)', function () {
    [$baku, $singapore] = bakuDigestWeekend($this->season);
    $ivan = weeklyLap('Иван Петров', 150000);

    // One player with two laps in review is one time waiting, not two.
    $bot = User::factory()->create(['name' => 'Бот Ботев']);
    GameLapRecord::factory()->for($bot)->inReview()->create(['track_slug' => 'baku', 'lap_ms' => 140000, 'created_at' => now()->subHours(2)]);
    GameLapRecord::factory()->for($bot)->inReview('p1_margin')->create(['track_slug' => 'baku', 'lap_ms' => 141000, 'created_at' => now()->subHours(1)]);
    // Before the week, on another track, or already decided: not this mail's.
    GameLapRecord::factory()->inReview()->create(['track_slug' => 'baku', 'lap_ms' => 139000, 'created_at' => now()->subDays(9)]);
    GameLapRecord::factory()->inReview()->create(['track_slug' => 'monza', 'lap_ms' => 80000, 'created_at' => now()->subHours(2)]);
    GameLapRecord::factory()->create([
        'track_slug' => 'baku', 'lap_ms' => 138000, 'verify_status' => 'rejected', 'review_reason' => 'fast_bot',
        'flagged_at' => now()->subHours(3), 'reviewed_at' => now()->subHour(), 'created_at' => now()->subHours(3),
    ]);

    $blocks = app(GameMailBlocks::class);
    $block = $blocks->digest($baku, $singapore);
    $html = (new WeeklyDigestMail($baku, [], [], game: $blocks->forRecipient($block, $ivan)))->render();

    expect($block['in_review'])->toBe(1)
        ->and($blocks->forRecipient($block, $ivan)['in_review'])->toBe(1)
        ->and(array_column($block['top'], 'name'))->toBe(['Иван П.'])
        ->and(strip_tags($html))->toContain('1 време от седмицата чака проверка и не е в това писмо.')
        ->and($html)->not->toContain('Бот Б.')
        ->and($html)->not->toContain('2:20.000');
});

it('counts the times waiting in review in the plural, also when they are all the week has (LB-A30)', function () {
    [$baku, $singapore] = bakuDigestWeekend($this->season);
    GameLapRecord::factory()->inReview()->create(['track_slug' => 'baku', 'lap_ms' => 140000, 'created_at' => now()->subHours(2)]);
    GameLapRecord::factory()->inReview('p1_margin')->create(['track_slug' => 'baku', 'lap_ms' => 141000, 'created_at' => now()->subHours(3)]);

    $blocks = app(GameMailBlocks::class);
    $block = $blocks->digest($baku, $singapore);
    $text = strip_tags((new WeeklyDigestMail($baku, [], [], game: $blocks->forRecipient($block, null)))->render());

    expect($block['top'])->toBe([])
        ->and($block['in_review'])->toBe(2)
        ->and($text)->toContain('2 времена от седмицата чакат проверка и не са в това писмо.')
        ->and($text)->not->toContain('1 време от седмицата')
        ->and($text)->not->toContain('Тази седмица няма нови времена');

    // Once decided they are ordinary laps, and the next mail ranks them.
    GameLapRecord::query()->inReview()->update(['verify_status' => 'verified', 'reviewed_at' => now()]);
    $decided = $blocks->digest($baku, $singapore);
    $text = strip_tags((new WeeklyDigestMail($baku, [], [], game: $blocks->forRecipient($decided, null)))->render());

    expect($decided['in_review'])->toBe(0)
        ->and($decided['players'])->toBe(2)
        ->and($text)->not->toContain('чака проверка')
        ->and($text)->not->toContain('чакат проверка');
});

it('shows a name with „<" once escaped, the way the member wrote it', function () {
    [$baku, $singapore] = bakuDigestWeekend($this->season);
    weeklyLap('Иван<3', 150000);

    $block = app(GameMailBlocks::class)->forRecipient(app(GameMailBlocks::class)->digest($baku, $singapore), null);
    $html = (new WeeklyDigestMail($baku, [], [], game: $block))->render();

    expect($html)->toContain('Иван&lt;3')
        ->and($html)->not->toContain('&amp;lt;')
        ->and($html)->not->toContain('Иван\\');
});

it('still sends the Friday preview, without the game line, when building the line fails', function () {
    Mail::fake();
    Exceptions::fake();

    gameMailRace($this->season, 'baku', ['race_datetime_utc' => now()->addDays(2)]);
    User::factory()->create(['email' => 'igrach@example.bg']);

    $this->partialMock(GameMailBlocks::class, function (MockInterface $mock) {
        $mock->expects('preview')->andThrow(new RuntimeException('ghost file unreadable'));
    });

    $this->artisan('f1:race-preview')->assertSuccessful();

    Mail::assertSent(RaceWeekendPreviewMail::class, fn (RaceWeekendPreviewMail $mail) => $mail->hasTo('igrach@example.bg')
        && $mail->game === null
        && str_contains($mail->render(), 'Подай прогноза'));
    Exceptions::assertReported(fn (RuntimeException $e) => $e->getMessage() === 'ghost file unreadable');
});

it('still sends the digest, without the game block, when building the block fails', function () {
    Mail::fake();
    Exceptions::fake();

    bakuDigestWeekend($this->season);
    $member = User::factory()->create();
    NewsletterSubscriber::create(['email' => 'abonat@example.bg', 'unsubscribe_token' => 'tok-fail', 'subscribed_at' => now()]);

    $this->partialMock(GameMailBlocks::class, function (MockInterface $mock) {
        $mock->expects('digest')->andThrow(new RuntimeException('lost connection'));
    });

    $this->artisan('f1:weekly-digest', ['--any-hour' => true])->assertSuccessful();

    Mail::assertSent(WeeklyDigestMail::class, fn (WeeklyDigestMail $mail) => $mail->hasTo($member->email)
        && $mail->game === null
        && ! str_contains($mail->render(), 'Играта'));
    Mail::assertSent(WeeklyDigestMail::class, fn (WeeklyDigestMail $mail) => $mail->hasTo('abonat@example.bg') && $mail->game === null);
    Exceptions::assertReported(fn (RuntimeException $e) => $e->getMessage() === 'lost connection');
});
