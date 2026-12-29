<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Console\Commands\Concerns\SendsBulkMail;
use App\Mail\QuizWeeklyMail;
use App\Models\NewsletterSend;
use App\Models\QuizQuestion;
use App\Services\Newsletter\NewsletterAudience;
use App\Services\Telegram\TelegramClient;
use Illuminate\Console\Command;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\URL;

/**
 * Понеделнишкият анонс на куиза: писмо до всички + пост в Telegram канала.
 *
 * Писмото носи и „Знаеш ли, че…" — по една функция на сайта, избрана
 * детерминистично по седмицата. Двете задачи са в едно писмо нарочно:
 * отделно „запознавателно" писмо в случаен ден би преляло пощата.
 */
class QuizWeeklyAnnounceCommand extends Command
{
    use SendsBulkMail;

    protected $signature = 'padok:quiz-monday
        {--dry-run : Само отчита кой би получил писмо}
        {--force : Праща дори ако тази седмица вече е обявена}';

    protected $description = 'Обявява новия седмичен куиз: имейл до всички + пост в Telegram канала.';

    /**
     * Функциите за „Знаеш ли, че…". Ротацията е по ISO седмицата, така че
     * всяка изкарва своя ред; нова функция → нов ред тук.
     *
     * @var array<int, array{title:string, text:string, path:string, feature?:string}>
     */
    private const SPOTLIGHTS = [
        ['title' => 'Търсачката', 'text' => 'Пилоти, отбори, състезания, новини и речникът — на едно място, на кирилица и латиница.', 'path' => '/tarsene'],
        ['title' => 'Календарът в телефона ти', 'text' => 'Абонирай се за .ics календара и всички сесии влизат в телефона ти, в софийско време, с едно докосване.', 'path' => '/calendar'],
        ['title' => 'Разбивката на прогнозата', 'text' => 'След всяко състезание виждаш кое точно си познал — позиция по позиция, бонус по бонус.', 'path' => '/leaderboard'],
        ['title' => 'Чуждите прогнози', 'text' => 'След заключването на кръга виждаш какво са заложили останалите — и кой е рискувал.', 'path' => '/calendar'],
        ['title' => 'Значките', 'text' => 'Профилът показва всички значки и как се печели всяка — включително тези, които още гониш.', 'path' => '/leaderboard'],
        ['title' => 'Историята на пистата', 'text' => 'Страницата на всеки предстоящ кръг показва последните победители и рекордите на пистата.', 'path' => '/calendar'],
        ['title' => 'Речникът', 'text' => 'Всички термини на Формула 1, обяснени на български — от апекс до porpoising.', 'path' => '/terminologiya'],
        ['title' => 'Таймингът на живо', 'text' => 'По време на сесия виждаш позициите и интервалите в реално време, направо в сайта.', 'path' => '/live', 'feature' => 'live_timing'],
    ];

    /**
     * The game as „Знаеш ли, че…". It is an external entry point (a mail),
     * so the link carries UTM parameters, not the internal `src`; the
     * campaign is the ISO week, added when the spotlight is presented.
     *
     * Pinned to the ISO weeks in config('quiz.game_spotlight_weeks') rather
     * than appended to SPOTLIGHTS: a pin overrides the pick for that week
     * only, while appending would first surface the game in week 44 and
     * reshuffle every other week's pick. The weeks live in config so they can
     * follow the actual release date without a deploy. A pin whose feature is
     * off falls back to the rotation.
     *
     * @var array{title:string, text:string, path:string, utm:array<string, string>, cta:string, feature:string, desktop_hint:bool}
     */
    private const GAME_SPOTLIGHT = [
        'title' => 'Играта',
        'text' => 'Пистите от календара, построени по карта, с истинските им завои, а в Спа и с истинското изкачване. Караш направо в браузъра, без инсталация.',
        'path' => '/game',
        'utm' => ['utm_source' => 'quiz', 'utm_medium' => 'email'],
        'cta' => 'Изкарай една обиколка →',
        'feature' => 'game',
        'desktop_hint' => true,
    ];

    /** An ISO week key as isoFormat('GGGG-[W]WW') prints it. */
    private const ISO_WEEK_PATTERN = '/^\d{4}-W\d{2}$/';

    public function handle(NewsletterAudience $audience, TelegramClient $telegram): int
    {
        if (! config('features.quiz')) {
            $this->info('FEATURE_QUIZ е изключен — пропускаме.');

            return self::SUCCESS;
        }

        if (! QuizQuestion::query()->active()->exists()) {
            $this->warn('Няма активни въпроси — няма какво да обявяваме.');

            return self::SUCCESS;
        }

        $now = Carbon::now('Europe/Sofia');
        $week = (int) $now->isoWeek();
        $isoWeekKey = $now->isoFormat('GGGG-[W]WW');
        $mailType = 'quiz-monday-'.$isoWeekKey;

        if (! $this->option('force') && NewsletterSend::query()->where('mail_type', $mailType)->exists()) {
            $this->info('Тази седмица вече е обявена — пропускаме. (--force за повторно)');

            return self::SUCCESS;
        }

        $recipients = $audience->users();
        $subscribers = $audience->subscribersWithoutAccount($recipients);

        if ($this->option('dry-run')) {
            $this->info("[dry-run] Биха получили писмо: {$recipients->count()} потребители + {$subscribers->count()} абонати. Функция на седмицата: „{$this->spotlight($week, $isoWeekKey)['title']}“.");

            return self::SUCCESS;
        }

        NewsletterSend::create(['mail_type' => $mailType, 'sent_at' => now()]);

        $spotlight = $this->spotlight($week, $isoWeekKey);

        foreach ($recipients as $user) {
            $this->sendMail($user, new QuizWeeklyMail(
                week: $week,
                spotlight: $spotlight,
                userUnsubscribeUrl: URL::signedRoute('newsletter.user-unsubscribe', ['user' => $user->id]),
            ));
        }

        foreach ($subscribers as $subscriber) {
            $this->sendMail($subscriber->email, new QuizWeeklyMail(
                week: $week,
                spotlight: $spotlight,
                unsubscribeToken: $subscriber->unsubscribe_token,
            ));
        }

        $this->postToChannel($telegram, $week);

        $this->info("Обявено: {$recipients->count()} потребители + {$subscribers->count()} абонати + каналът.");

        $this->reportMailOutcome();

        return self::SUCCESS;
    }

    /**
     * Функцията на седмицата — закачената за тази седмица, ако има такава,
     * иначе детерминистично по ISO номера, само от включените модули.
     *
     * @return array{title:string, text:string, url:string, cta?:string}
     */
    private function spotlight(int $week, string $isoWeekKey): array
    {
        if (in_array($isoWeekKey, $this->gameSpotlightWeeks(), true) && $this->spotlightEnabled(self::GAME_SPOTLIGHT)) {
            return $this->presentSpotlight(self::GAME_SPOTLIGHT, $isoWeekKey);
        }

        $available = array_values(array_filter(self::SPOTLIGHTS, fn (array $item) => $this->spotlightEnabled($item)));

        return $this->presentSpotlight($available[$week % count($available)], $isoWeekKey);
    }

    /**
     * The ISO weeks pinned to the game: a comma-separated env value or an
     * array. Case and spaces are forgiven („2026-w42, 2026-W43"); anything
     * that is not a week key is ignored rather than failing the Monday send.
     *
     * @return array<int, string>
     */
    private function gameSpotlightWeeks(): array
    {
        $configured = config('quiz.game_spotlight_weeks', []);
        $weeks = is_array($configured) ? $configured : explode(',', (string) $configured);

        return array_values(array_filter(
            array_map(fn (mixed $week): string => strtoupper(trim((string) $week)), $weeks),
            fn (string $week): bool => preg_match(self::ISO_WEEK_PATTERN, $week) === 1,
        ));
    }

    /**
     * @param  array{feature?:string}  $item
     */
    private function spotlightEnabled(array $item): bool
    {
        return ! isset($item['feature']) || (bool) config("features.{$item['feature']}");
    }

    /**
     * @param  array{title:string, text:string, path:string, utm?:array<string, string>, cta?:string, desktop_hint?:bool}  $item
     * @return array{title:string, text:string, url:string, cta?:string}
     */
    private function presentSpotlight(array $item, string $isoWeekKey): array
    {
        $text = $item['text'];

        // Mail copy keeps „най-добре на компютър" until the phone
        // reliability fix is verified on real devices.
        if (($item['desktop_hint'] ?? false) && config('game.promo.desktop_hint', true)) {
            $text .= ' Най-добре на компютър.';
        }

        $url = url($item['path']);

        // Tracked links name the week they went out in, so two pinned
        // Mondays stay apart in game_visits without leaning on timestamps.
        if (isset($item['utm'])) {
            $url .= '?'.http_build_query([...$item['utm'], 'utm_campaign' => strtolower($isoWeekKey)]);
        }

        $presented = [
            'title' => $item['title'],
            'text' => $text,
            'url' => $url,
        ];

        if (isset($item['cta'])) {
            $presented['cta'] = $item['cta'];
        }

        return $presented;
    }

    /**
     * Краткият пост в канала. Без него понеделник минава тихо — а каналът е
     * безплатният мегафон. Грешка тук не проваля писмата: те вече са в
     * опашката.
     */
    private function postToChannel(TelegramClient $telegram, int $week): void
    {
        if (! $telegram->hasCredentials()) {
            $this->warn('Без Telegram креденшъли — постът в канала е пропуснат.');

            return;
        }

        $url = url('/quiz');

        try {
            $telegram->send(
                "🧠 <b>Куизът на седмица {$week} е тук!</b>\n\n"
                ."10 нови въпроса, еднакви за всички. Точка при първия верен отговор — втори опит няма.\n\n"
                ."<a href=\"{$url}\">Реши ги в Падок</a>",
            );
        } catch (\Throwable $e) {
            $this->warn("Постът в канала се провали: {$e->getMessage()}");
        }
    }
}
