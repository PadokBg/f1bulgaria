<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Console\Commands\Concerns\SendsBulkMail;
use App\Mail\RaceResultMail;
use App\Models\NewsletterSend;
use App\Models\Race;
use App\Services\Predictions\LeaderboardService;
use Illuminate\Console\Command;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\URL;

/**
 * Затваря уикенда: писмо до всеки, подал прогноза, с това какво е донесла.
 *
 * Досега кръгът свършваше в тишина. Подсещането преди заключването връщаше
 * хората веднъж, но след състезанието нищо не ги викаше обратно — оттам и
 * картината на прода: 21 души са прогнозирали, 15 от тях точно по веднъж.
 *
 * Изпраща се САМО на подалите прогноза за този кръг. Това не е разпращане, а
 * отговор на собственото им действие — затова и текстът го казва изрично.
 *
 * Зад флаг `features.race_result_mail` (изключен по подразбиране). Политиката
 * за поверителност изброява писмото от самото начало (StaticPageController,
 * „писмо след състезанието с точките от твоята прогноза"), така че флагът
 * пази само от пускане преди деплой на тази версия.
 *
 * It only ever writes about the LATEST race, and only while it is fresh. The
 * first version picked "the latest scored race not mailed yet"; enabled
 * mid-season with no send history, the 21:30 daily run walked backwards
 * through the calendar — rounds 14, 13, 12 on three consecutive nights
 * (20–22.09.2026) — and cost opt-outs. A result mail about a race from weeks
 * ago is noise, so an older race is never a fallback.
 */
class RaceResultMailCommand extends Command
{
    use SendsBulkMail;

    /**
     * How long after the start a race still gets its result mail. Three
     * nightly runs are enough to wait out a late results sync or scoring.
     */
    private const FRESHNESS_HOURS = 72;

    protected $signature = 'f1:race-result-mail
        {--race= : ID на състезание (ръчен пуск)}
        {--force : Праща дори ако вече е пращано за този кръг}
        {--dry-run : Само отчита кой би получил писмо}';

    protected $description = 'Праща на прогнозиралите какво им донесе прогнозата за последното състезание (до '
        .self::FRESHNESS_HOURS.' ч след старта).';

    public function handle(LeaderboardService $leaderboard): int
    {
        if (! config('features.race_result_mail') && ! $this->option('dry-run')) {
            $this->warn('features.race_result_mail е изключен — нищо не се праща. (--dry-run работи и така.)');

            return self::SUCCESS;
        }

        $manualId = filled($this->option('race')) ? (string) $this->option('race') : null;
        $race = $this->resolveRace($manualId);

        if ($race === null && $manualId !== null) {
            $this->error("Няма състезание с ID [{$manualId}].");

            return self::FAILURE;
        }

        if ($race === null) {
            $this->info('Няма състезание през последните '.self::FRESHNESS_HOURS.' часа — пропускаме.');

            return self::SUCCESS;
        }

        if (! $this->option('force') && $this->alreadySent($race)) {
            $this->info("Вече е пращано за кръг [{$race->id}] — пропускаме.");

            return self::SUCCESS;
        }

        // Само точкувани прогнози: непоточкувана прогноза няма какво да каже.
        $predictions = $race->predictions()
            ->whereHas('score')
            ->whereHas('user', fn ($query) => $query
                ->whereNull('banned_at')
                ->whereNull('email_opt_out_at'))
            ->with(['score', 'user'])
            ->get();

        if ($predictions->isEmpty()) {
            $this->info("Кръг [{$race->id}] няма точкувани прогнози с получатели — пропускаме.");

            return self::SUCCESS;
        }

        // Мястото В КРЪГА се смята веднъж за всички, не по веднъж на човек.
        $points = $predictions->mapWithKeys(
            fn ($prediction) => [$prediction->id => (int) ($prediction->score?->points ?? 0)]
        );
        $total = $points->count();

        $seasonRanks = $this->seasonRanks($race, $leaderboard);

        if ($this->option('dry-run')) {
            $this->info("[dry-run] {$total} прогнозирали биха получили резултата за „{$race->name_bg}“.");

            return self::SUCCESS;
        }

        foreach ($predictions as $prediction) {
            $mine = $points->get($prediction->id, 0);

            $this->sendMail($prediction->user, new RaceResultMail(
                $race,
                $mine,
                (array) ($prediction->score?->breakdown_json ?? []),
                [
                    'rank' => $points->filter(fn (int $value) => $value > $mine)->count() + 1,
                    'total' => $total,
                ],
                $seasonRanks[$prediction->user_id] ?? null,
                URL::signedRoute('newsletter.user-unsubscribe', ['user' => $prediction->user_id]),
            ));
        }

        $this->markSent($race);

        $this->info("Резултатите са изпратени: {$total} прогнозирали за „{$race->name_bg}“.");

        $this->reportMailOutcome();

        return self::SUCCESS;
    }

    /**
     * Мястото на всеки в класирането за сезона, по user_id.
     *
     * @return array<int, int>
     */
    private function seasonRanks(Race $race, LeaderboardService $leaderboard): array
    {
        $season = $race->season;

        if ($season === null) {
            return [];
        }

        return $leaderboard->forSeason($season)
            ->mapWithKeys(fn (array $row): array => [(int) $row['user']->id => (int) $row['position']])
            ->all();
    }

    /**
     * Кръгът, за който пишем: изрично подаденият (ръчен пуск), иначе САМО
     * последното започнало състезание, и то до FRESHNESS_HOURS след старта.
     *
     * Deliberately not "the latest scored" and never "the latest not mailed
     * yet": if the latest race is not scored yet, the run waits for the next
     * night; if it was already mailed, or has no predictions, nothing older
     * is picked up in its place.
     */
    private function resolveRace(?string $manualId): ?Race
    {
        if ($manualId !== null) {
            return Race::query()->find($manualId);
        }

        $latest = Race::query()
            ->whereNotNull('race_datetime_utc')
            ->where('race_datetime_utc', '<', Carbon::now())
            ->orderByDesc('race_datetime_utc')
            ->first();

        if ($latest === null || $latest->race_datetime_utc->lessThan(Carbon::now()->subHours(self::FRESHNESS_HOURS))) {
            return null;
        }

        return $latest;
    }

    private function alreadySent(Race $race): bool
    {
        return NewsletterSend::query()
            ->where('mail_type', NewsletterSend::TYPE_RACE_RESULT)
            ->where('race_id', $race->id)
            ->exists();
    }

    private function markSent(Race $race): void
    {
        NewsletterSend::create([
            'mail_type' => NewsletterSend::TYPE_RACE_RESULT,
            'race_id' => $race->id,
            'sent_at' => Carbon::now(),
        ]);
    }
}
