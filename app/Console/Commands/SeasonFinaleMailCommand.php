<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Console\Commands\Concerns\SendsBulkMail;
use App\Mail\SeasonFinaleMail;
use App\Models\NewsletterSend;
use App\Models\Prediction;
use App\Models\Season;
use App\Models\User;
use App\Services\Predictions\LeaderboardService;
use Illuminate\Console\Command;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\URL;

/**
 * Благодарност в края на сезона към всички, които са играли в Лигата на
 * прогнозите. Пуска се РЪЧНО, след като последният кръг е точкуван.
 *
 * Получатели: подалите поне една прогноза за сезона, без банатите и спрелите
 * имейлите. Бюлетинните абонати без акаунт не са играли и не го получават.
 * Всеки вижда мястото си, точките и броя прогнози; първите трима получават
 * версия, в която им казваме, че ще им пишем лично за наградата.
 *
 * Отказва, докато класирането не е крайно: писмо „завърши трети" не може да
 * се върне, ако последният кръг те е направил втори. Иначе е същият договор
 * като при другите еднократни писма: идемпотентно през newsletter_sends,
 * --dry-run показва кой какво би получил, --force праща повторно нарочно,
 * пращането е синхронно (SendsBulkMail).
 */
class SeasonFinaleMailCommand extends Command
{
    use SendsBulkMail;

    protected $signature = 'padok:season-finale
        {--season= : Година на сезона (по подразбиране текущият)}
        {--dry-run : Само показва кой какво би получил}
        {--force : Праща дори ако писмото за този сезон вече е изпращано}';

    protected $description = 'Благодарствено писмо в края на сезона до всички, играли в Лигата на прогнозите, с крайното им място.';

    public function handle(LeaderboardService $leaderboard): int
    {
        $season = $this->resolveSeason();

        if ($season === null) {
            $this->error('Няма такъв сезон.');

            return self::FAILURE;
        }

        $unfinished = $this->unfinishedReason($season);

        if ($unfinished !== null) {
            $this->error($unfinished);

            return self::FAILURE;
        }

        $standings = $leaderboard->forSeason($season);

        if ($standings->isEmpty()) {
            $this->error("Никой не е играл през сезон {$season->year}. Няма на кого да пиша.");

            return self::FAILURE;
        }

        $tie = $this->tieAtPrizePlaces($standings);

        if ($tie !== null) {
            $this->error($tie);

            return self::FAILURE;
        }

        $mailType = "season-finale-{$season->year}";

        if (! $this->option('force') && $this->alreadySent($mailType)) {
            $this->info("Писмото за сезон {$season->year} вече е изпращано. Пропускаме. (--force за повторно)");

            return self::SUCCESS;
        }

        $recipients = $this->reachableParticipants($standings);
        $skipped = $standings->count() - $recipients->count();

        // Писмото кани „просто отговори". Без Reply-To отговорите отиват към
        // novini@padok.bg, който няма пощенска кутия (виж config/mail.php).
        if (blank(config('mail.reply_to.address'))) {
            $this->warn('MAIL_REPLY_TO_ADDRESS не е зададен. Отговорите на писмото ще се загубят.');
        }

        if ($this->option('dry-run')) {
            $this->table(
                ['Място', 'Играч', 'Точки', 'Прогнози', 'Писмо'],
                $recipients->map(fn (array $row): array => [
                    $row['position'],
                    $row['user']->name,
                    $row['points'],
                    $row['predictions'],
                    $row['position'] <= SeasonFinaleMail::PRIZE_PLACES ? 'награда' : 'благодарност',
                ])->all(),
            );

            $this->info("[dry-run] Биха получили писмо: {$recipients->count()} от {$standings->count()} играчи ({$skipped} са спрели имейлите или са банати).");

            return self::SUCCESS;
        }

        if ($recipients->isEmpty()) {
            $this->info('Всички играчи са спрели имейлите. Няма на кого да пиша.');

            return self::SUCCESS;
        }

        // Маркираме ПРЕДИ пращането, както при другите писма: дублиран пуск
        // вижда записа и не праща втори път.
        NewsletterSend::create([
            'mail_type' => $mailType,
            'sent_at' => now(),
        ]);

        foreach ($recipients as $row) {
            $this->sendMail($row['user'], new SeasonFinaleMail(
                seasonYear: $season->year,
                position: $row['position'],
                participants: $standings->count(),
                points: $row['points'],
                predictions: $row['predictions'],
                userUnsubscribeUrl: URL::signedRoute('newsletter.user-unsubscribe', ['user' => $row['user']->id]),
            ));
        }

        $this->info("Писмото е изпратено до {$recipients->count()} от {$standings->count()} играчи ({$skipped} са спрели имейлите или са банати).");

        $this->reportMailOutcome();

        return self::SUCCESS;
    }

    private function resolveSeason(): ?Season
    {
        $year = $this->option('season');

        if ($year === null) {
            return Season::current();
        }

        return Season::query()->where('year', (int) $year)->first();
    }

    /**
     * Защо класирането още не е крайно, или null, ако е.
     */
    private function unfinishedReason(Season $season): ?string
    {
        $upcoming = $season->races()->where('race_datetime_utc', '>', now())->count();

        if ($upcoming > 0) {
            return "Сезон {$season->year} още не е свършил (предстоящи състезания: {$upcoming}).";
        }

        // Само резултатите от спринта не стигат: прогнозите са за състезанието.
        $withoutResults = $season->races()
            ->whereDoesntHave('results', fn (Builder $query) => $query->where('session_type', 'race'))
            ->orderBy('round')
            ->pluck('name');

        if ($withoutResults->isNotEmpty()) {
            return 'Няма резултати за '.$withoutResults->implode(', ').'. Класирането още не е крайно. Изчакай f1:sync-results и опитай пак.';
        }

        $unscored = Prediction::query()
            ->whereHas('race', fn (Builder $query) => $query->where('season_id', $season->id))
            ->whereDoesntHave('score')
            ->count();

        if ($unscored > 0) {
            return "Неточкувани прогнози: {$unscored}. Класирането още не е крайно. Опитай пак след точкуването.";
        }

        return null;
    }

    /**
     * Пълно равенство (точки И брой прогнози) около наградните места.
     * LeaderboardService тогава ги нарежда по реда в базата, тоест случайно
     * би решило кой е трети. Това го решава човек, не писмото.
     *
     * @param  Collection<int, array{position:int, user:User, points:int, predictions:int}>  $standings
     */
    private function tieAtPrizePlaces(Collection $standings): ?string
    {
        for ($index = 0; $index < SeasonFinaleMail::PRIZE_PLACES; $index++) {
            $upper = $standings->get($index);
            $lower = $standings->get($index + 1);

            if ($upper === null || $lower === null) {
                return null;
            }

            if ($upper['points'] === $lower['points'] && $upper['predictions'] === $lower['predictions']) {
                return "Равенство за място #{$upper['position']}: {$upper['user']->name} и {$lower['user']->name} са с по {$upper['points']} точки от {$upper['predictions']} прогнози. Сайтът ги нарежда случайно. Реши наградните места ръчно и тогава прати.";
            }
        }

        return null;
    }

    /**
     * Играчите, на които може да се пише, в реда на класирането. Мястото
     * остава това от сайта, дори някой над тях да е спрял имейлите.
     *
     * @param  Collection<int, array{position:int, user:User, points:int, predictions:int}>  $standings
     * @return Collection<int, array{position:int, user:User, points:int, predictions:int}>
     */
    private function reachableParticipants(Collection $standings): Collection
    {
        // LeaderboardService връща User само с id, име и аватар, без имейла.
        $reachable = User::query()
            ->whereIn('id', $standings->map(fn (array $row): int => $row['user']->id))
            ->whereNull('banned_at')
            ->whereNull('email_opt_out_at')
            ->get()
            ->keyBy('id');

        return $standings
            ->filter(fn (array $row): bool => $reachable->has($row['user']->id))
            ->map(fn (array $row): array => [...$row, 'user' => $reachable->get($row['user']->id)])
            ->values();
    }

    private function alreadySent(string $mailType): bool
    {
        return NewsletterSend::query()
            ->where('mail_type', $mailType)
            ->exists();
    }
}
