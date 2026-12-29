<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Models\RaceDataRecap;
use App\Models\RaceSession;
use App\Models\Season;
use App\Models\TeamNewsItem;
use App\Services\Game\GameAnnouncement;
use App\Services\Game\GameWeekPromo;
use App\Services\Hero\HeroRaceContext;
use App\Services\Hero\NextRaceResolver;
use App\Services\Hero\PostRaceWinnerResolver;
use App\Services\Homepage\ThisDayInF1Service;
use App\Services\LiveTiming\OpenF1Client;
use App\Services\LiveTiming\OpenF1TokenManager;
use App\Services\Predictions\LeaderboardService;
use App\Services\Predictions\PredictionCtaService;
use App\Services\Predictions\PredictionLockService;
use App\Services\Races\RaceNameLocalizer;
use App\Services\Tsolov\TsolovMeter;
use App\Support\DriverName;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Cache;
use Inertia\Inertia;
use Inertia\Response;

class HomeController extends Controller
{
    public function index(
        NextRaceResolver $resolver,
        ThisDayInF1Service $thisDay,
        OpenF1Client $openF1,
        OpenF1TokenManager $tokens,
        PredictionLockService $locks,
        PredictionCtaService $predictionCta,
        LeaderboardService $leaderboard,
        TsolovMeter $tsolov,
        GameAnnouncement $gameAnnouncement,
    ): Response {
        $hero = $resolver->resolve();

        return Inertia::render('Home', [
            'hero' => $this->heroProp($hero, $locks),
            'liveSession' => $this->liveSession($openF1, $tokens),
            'thisDay' => $thisDay->forDate(Carbon::now('Europe/Sofia')),
            'dataRecap' => $this->latestDataRecap(),
            'topNews' => $this->topNews(),
            'predictionCta' => $this->predictionCta($hero, $predictionCta),
            'gameTeaser' => $this->gameTeaser(),
            'gameAnnouncement' => $gameAnnouncement->strip('home'),
            'tsolov' => $tsolov->summary(),
            // Не е optional/defer нарочно: и двете биха го скрили при първо
            // зареждане, а смисълът му е да се види веднага. Гостът не плаща —
            // me() излиза с null преди която и да е заявка.
            'me' => $this->me($leaderboard),
        ]);
    }

    /**
     * The game teaser: the weekend track, the target (the official ghost),
     * the top 3 solo laps and a separate line for the best race. Without it
     * the game is invisible to everyone who never clicked „Игра“.
     *
     * All of it comes from GameWeekPromo, the same source as the race page,
     * the mails and the Telegram posts, so the numbers never disagree.
     *
     * @return array<string, mixed>|null
     */
    private function gameTeaser(): ?array
    {
        return app(GameWeekPromo::class)->current('home');
    }

    /**
     * Последният рекап с данни — блокът с числата над новините.
     *
     * Стои на началната, а не само в /danni, по проста причина: разделът е нов
     * и никой не го знае, а материалът има срок. Дните след кръга са единствените,
     * в които го търсят.
     *
     * Кешът е кратък: рекапът се сменя веднъж на две седмици, но началната е
     * най-натоварената страница и не бива да прави още една заявка на посещение.
     *
     * @return array<string, mixed>|null
     */
    private function latestDataRecap(): ?array
    {
        if (! config('features.data_recap')) {
            return null;
        }

        return Cache::remember('home:data-recap', now()->addMinutes(10), function (): ?array {
            $recap = RaceDataRecap::query()
                ->ready()
                ->with('race:id,round,name,jolpica_id,circuit,race_datetime_utc')
                // По ДАТАТА НА СЪСТЕЗАНИЕТО, не по кога е сметнат рекапът.
                // Наваксването назад преизчислява стари кръгове и подредбата
                // по generated_at изкара Абу Даби от миналия сезон на
                // началната страница.
                ->join('races', 'races.id', '=', 'race_data_recaps.race_id')
                ->orderByDesc('races.race_datetime_utc')
                ->select('race_data_recaps.*')
                ->first();

            if ($recap?->race === null) {
                return null;
            }

            return [
                'race_id' => $recap->race->id,
                'race' => $recap->race->name_bg,
                'round' => $recap->race->round,
                'headline' => $recap->headline,
                // Три точки: колкото се четат, преди човек да реши дали да влезе.
                'bullets' => array_slice((array) ($recap->facts['bullets'] ?? []), 0, 3),
                'winner' => $recap->facts['winner'] ?? null,
                'top_speed' => $recap->facts['top_speed'] ?? null,
                'fastest_lap' => $recap->facts['fastest_lap'] ?? null,
            ];
        });
    }

    /**
     * Личното състояние на влезлия: къде е в лигата и с колко точки.
     *
     * Допълва predictionCta, а не го дублира — CTA-то се показва, когато НЯМА
     * прогноза, това се показва, когато има. Дотук влезлият виждаше точно
     * същата начална страница като анонимния.
     *
     * @return array{rank:?int, players:int, points:int, predictions:int}|null
     */
    private function me(LeaderboardService $leaderboard): ?array
    {
        $user = request()->user();
        $season = Season::current();

        if ($user === null || $season === null) {
            return null;
        }

        $stats = $leaderboard->userStats($user, $season);

        // Никога неигралият няма позиция — за него CTA-то върши работа.
        if ($stats['predictions'] === 0) {
            return null;
        }

        $board = $leaderboard->forSeason($season);
        $entry = $board->first(fn (array $row) => $row['user']->id === $user->id);

        return [
            'rank' => $entry['position'] ?? null,
            'players' => $board->count(),
            'points' => $stats['points'],
            'predictions' => $stats['predictions'],
        ];
    }

    /**
     * Покана към прогноза за предстоящия кръг.
     *
     * Причината да съществува: деветимата, които се връщат редовно, попадаха на
     * начална страница, която не ги канеше никъде — трябваше сами да се сетят за
     * лигата и да я намерят в менюто (измерено 12.08.2026: 9 връщащи се, 4
     * прогнозиращи).
     *
     * Гостът също го вижда, но с друг текст и към регистрация: човек, който се
     * записва ЗАРАДИ лигата, идва с намерение да играе — точно това липсва на
     * сегашните регистрации.
     *
     * When it stays quiet is PredictionCtaService's rule, shared with the
     * game's lobby; this only shapes it for the banner.
     *
     * @return array{race:string, url:string, deadline:?string, days:?int, guest:bool}|null
     */
    private function predictionCta(HeroRaceContext $hero, PredictionCtaService $predictionCta): ?array
    {
        $cta = $predictionCta->forRace($hero->race, request()->user());

        if ($cta === null) {
            return null;
        }

        $deadline = $cta['lockAt'];

        return [
            'race' => $cta['race']->name_bg,
            'url' => $cta['url'],
            'deadline' => $deadline?->copy()->setTimezone('Europe/Sofia')->format('d.m, H:i'),
            'days' => $deadline !== null ? (int) Carbon::now()->diffInDays($deadline, false) : null,
            'guest' => $cta['guest'],
        ];
    }

    /**
     * Лек проверител за активна сесия (кеширан 60s в клиента) — за live банера.
     *
     * @return array{name:string, circuit:?string}|null
     */
    private function liveSession(OpenF1Client $openF1, OpenF1TokenManager $tokens): ?array
    {
        // При изключен флаг банерът дори не се рендира (виж Home.vue), а
        // заявката е в рендер пътя: при авария на OpenF1 всеки посетител на
        // началната плаща таймаута. Проверката е първа нарочно.
        if (! config('features.live_timing')) {
            return null;
        }

        // Без OpenF1 кредитали live достъпът е блокиран по време на сесии (401),
        // затова не правим излишна заявка на всяко зареждане на началната страница.
        if (! $tokens->hasCredentials()) {
            return null;
        }

        $session = $openF1->getLiveSession();

        return $session !== null
            ? ['name' => $session['name'], 'circuit' => $session['circuit_short_name']]
            : null;
    }

    /**
     * Последни одобрени новини за заглавната страница.
     *
     * @return Collection<int, array<string, mixed>>
     */
    private function topNews()
    {
        return TeamNewsItem::query()
            ->inMainFeed()
            ->whereNotNull('title_bg')
            ->with('constructor')
            // Най-важната първо: началната я показва като голяма карта,
            // останалите като решетка. Дотук всичките шест бяха еднакви и
            // окото нямаше къде да се закачи.
            ->orderByDesc('importance_score')
            ->orderByDesc('published_at')
            ->limit(6)
            ->get()
            ->map(fn (TeamNewsItem $i) => [
                'slug' => $i->slug,
                'title' => $i->title_bg,
                'summary' => $i->summary_bg,
                'classification' => $i->classification?->label(),
                'importance' => $i->importance_score,
                'team' => $i->constructor?->name,
                'color' => $i->constructor?->color_hex,
                'image' => $i->featured_image,
                'published_at' => $i->published_at?->copy()->setTimezone('Europe/Sofia')->format('d.m.Y H:i'),
                'url' => $i->external_url,
            ]);
    }

    /**
     * @return array<string, mixed>
     */
    /**
     * Име на победителя: от нашите резултати, иначе от OpenF1 след финала.
     */
    private function winnerName(HeroRaceContext $ctx): ?array
    {
        if ($ctx->winner !== null) {
            return ['name' => DriverName::display($ctx->winner->slug, $ctx->winner->fullName())];
        }

        // Питаме OpenF1 само след като часовникът каже, че е свършило —
        // иначе бихме дърпали класиране на още течащо състезание.
        if (! $ctx->raceFinished || $ctx->race === null) {
            return null;
        }

        $name = app(PostRaceWinnerResolver::class)->displayName($ctx->race);

        return $name !== null ? ['name' => $name] : null;
    }

    private function heroProp(HeroRaceContext $ctx, PredictionLockService $locks): array
    {
        // Флаговете идват от ЧАСОВНИКА, не от резултатите. Победителят се
        // появява чак когато Jolpica публикува, а тя закъснява с часове —
        // дотогава hero-то твърдеше „Състезанието тече" за кръг, изкаран
        // отдавна, и канеше хората да прогнозират нещо заключено.
        return [
            'race_started' => $ctx->raceStarted,
            'race_finished' => $ctx->raceFinished,
            'predictions_locked' => $ctx->race !== null && $locks->isLocked($ctx->race),
            'state' => $ctx->state->value,
            'circuit_slug' => $ctx->circuitSlug,
            'countdown_to' => $ctx->countdownTo?->toIso8601String(),
            // Времето на сесията, към която броим (а НЕ времето на състезанието).
            'countdown_at_sofia' => $ctx->countdownTo
                ?->copy()->setTimezone('Europe/Sofia')->format('d.m.Y H:i'),
            'countdown_label' => $ctx->countdownLabel,
            'race' => $ctx->race ? [
                'id' => $ctx->race->id,
                'round' => $ctx->race->round,
                'name' => app(RaceNameLocalizer::class)->forRace($ctx->race),
                'circuit' => $ctx->race->circuit,
                'country' => $ctx->race->country,
                'race_at_sofia' => $ctx->race->race_datetime_utc
                    ?->copy()->setTimezone('Europe/Sofia')->format('d.m.Y H:i'),
            ] : null,
            'sessions' => $ctx->sessions->map(fn (RaceSession $s) => [
                'type' => $s->type->value,
                'label' => $s->type->label(),
                'at_sofia' => $s->scheduled_at_utc
                    ?->copy()->setTimezone('Europe/Sofia')->format('d.m H:i'),
            ])->values(),
            // Jolpica първо (авторитетна), OpenF1 само за да не чакаме часове
            // с празно hero. И двете са само за показване — точките се
            // начисляват единствено от синхрона с Jolpica.
            'winner' => $this->winnerName($ctx),
        ];
    }
}
