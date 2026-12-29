<?php

declare(strict_types=1);

use App\Mail\DailyActivityMail;
use App\Models\GameSession;
use App\Models\GameVisit;
use App\Models\User;
use App\Services\Game\GameFunnel;
use App\Services\Game\GameVisitRecorder;
use Carbon\CarbonImmutable;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Mail;

/*
 * Guest funnel steps in game_visits (growth-game-plan §2.13): how far a
 * guest's page load got on a track (sector1, lap) and anyone's share. They
 * must never change what the admin already reads for views and starts.
 */

beforeEach(function () {
    config(['features.game' => true, 'app.admin_report_email' => 'admin@padok.bg']);
    $this->travelTo(CarbonImmutable::parse('2026-09-24 12:00:00', 'Europe/Sofia'));
});

it('записва стъпките на госта с пистата и етикетите на линка', function (string $kind) {
    $this->withHeader('User-Agent', 'Mozilla/5.0 (Linux; Android 14) Chrome/128 Mobile Instagram 350.0')
        ->postJson(route('game.visit.store'), [
            'kind' => $kind,
            'track' => 'red_bull_ring',
            'device' => 'mobile',
            'utm_source' => 'share',
            'landing' => 'red_bull_ring',
        ])
        ->assertNoContent();

    $visit = GameVisit::query()->sole();

    expect($visit->kind)->toBe($kind)
        ->and($visit->track_slug)->toBe('red_bull_ring')
        ->and($visit->user_id)->toBeNull()
        ->and($visit->device)->toBe('mobile')
        ->and($visit->utm_source)->toBe('share')
        ->and($visit->landing)->toBe('red_bull_ring')
        ->and($visit->in_app)->toBe('instagram');
})->with(GameVisit::STEP_KINDS);

it('иска позната писта за всяка стъпка', function (string $kind) {
    $this->postJson(route('game.visit.store'), ['kind' => $kind, 'device' => 'desktop'])
        ->assertUnprocessable()
        ->assertJsonValidationErrors('track');
    $this->postJson(route('game.visit.store'), ['kind' => $kind, 'track' => 'nordschleife', 'device' => 'desktop'])
        ->assertUnprocessable()
        ->assertJsonValidationErrors('track');

    expect(GameVisit::query()->count())->toBe(0);
})->with(GameVisit::STEP_KINDS);

it('отказва непознат вид', function () {
    $this->postJson(route('game.visit.store'), ['kind' => 'finish', 'track' => 'spa', 'device' => 'desktop'])
        ->assertUnprocessable()
        ->assertJsonValidationErrors('kind');
});

it('всеки вид се побира в колоната kind', function (string $kind) {
    // game_visits.kind is varchar(8) (create_game_visits_table; DESCRIBE on
    // production, 25.09.2026). The SQLite test database ignores the length,
    // so a longer kind would pass every other test and fail on MySQL.
    expect(strlen($kind))->toBeLessThanOrEqual(8);
})->with(GameVisit::KINDS);

it('пуска споделяне от регистриран, но не и напредък — той е в game_sessions', function () {
    $player = User::factory()->create();

    $this->actingAs($player)
        ->postJson(route('game.visit.store'), ['kind' => 'share', 'track' => 'monza', 'device' => 'desktop'])
        ->assertNoContent();

    foreach (['start', 'sector1', 'lap'] as $kind) {
        $this->actingAs($player)
            ->postJson(route('game.visit.store'), ['kind' => $kind, 'track' => 'monza', 'device' => 'desktop'])
            ->assertForbidden();
    }

    $share = GameVisit::query()->sole();

    expect($share->kind)->toBe(GameVisit::KIND_SHARE)
        ->and($share->user_id)->toBe($player->id)
        ->and($share->track_slug)->toBe('monza');
});

it('не брои споделянето на админа', function () {
    $this->actingAs(User::factory()->create(['is_admin' => true]))
        ->postJson(route('game.visit.store'), ['kind' => 'share', 'track' => 'monza', 'device' => 'desktop'])
        ->assertNoContent();

    expect(GameVisit::query()->count())->toBe(0);
});

it('записва само стъпки през step()', function () {
    app(GameVisitRecorder::class)->step(Request::create('/game/visit', 'POST'), GameVisit::KIND_VIEW, 'monza', 'desktop');
})->throws(InvalidArgumentException::class);

it('не променя фунията, източниците и дневния ред в писмото', function () {
    // Two guests open, one starts; a registered player plays to the end of sector 1.
    GameVisit::factory()->mobile()->create(['visitor_key' => str_repeat('a', 64), 'utm_source' => 'telegram']);
    GameVisit::factory()->create(['visitor_key' => str_repeat('b', 64), 'src' => 'home']);
    GameVisit::factory()->start()->create(['visitor_key' => str_repeat('a', 64), 'utm_source' => 'telegram']);
    $player = User::factory()->create();
    GameVisit::factory()->create(['visitor_key' => str_repeat('c', 64), 'user_id' => $player->id]);
    GameSession::factory()->for($player)->create(['max_speed' => 150, 'max_progress' => 0.6]);

    $today = CarbonImmutable::now('Europe/Sofia');
    [$from, $to] = [$today->startOfDay()->utc(), $today->endOfDay()->utc()];
    $funnel = app(GameFunnel::class);

    $countsBefore = $funnel->counts($from, $to);
    $sourcesBefore = $funnel->sources($from, $to);

    // The steps: a new guest (never opened, e.g. a lost view beacon), the
    // starting guest, and the registered player's share — on labelled links.
    foreach (GameVisit::STEP_KINDS as $kind) {
        GameVisit::factory()->create(['visitor_key' => str_repeat('a', 64), 'kind' => $kind, 'track_slug' => 'monza', 'utm_source' => 'telegram']);
        GameVisit::factory()->mobile()->create(['visitor_key' => str_repeat('e', 64), 'kind' => $kind, 'track_slug' => 'spa', 'src' => 'mail']);
    }
    GameVisit::factory()->create(['visitor_key' => str_repeat('c', 64), 'user_id' => $player->id, 'kind' => GameVisit::KIND_SHARE, 'track_slug' => 'monza']);

    expect($funnel->counts($from, $to))->toBe($countsBefore)
        ->and($funnel->sources($from, $to))->toBe($sourcesBefore)
        ->and($countsBefore)->toMatchArray([
            'views' => 3,
            'mobile_views' => 1,
            'guest_openers' => 2,
            'user_openers' => 1,
            'guest_starts' => 1,
            'guest_starters' => 1,
            'sessions' => 1,
            'sector_one' => 1,
        ]);

    Mail::fake();
    $this->artisan('report:daily-activity')->assertSuccessful();

    Mail::assertSent(DailyActivityMail::class, function (DailyActivityMail $mail): bool {
        expect($mail->stats['game'])->toBe(
            '3 отваряния (1 от телефон) · 2 старта (1 от гости) · регистрирани: 1 човек до С1, 0 с валидна обиколка'
            .' · откъде (души): без етикет 1, home 1, telegram 1 · грешки: 0'
        );

        return true;
    });
});
