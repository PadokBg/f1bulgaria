<?php

declare(strict_types=1);

namespace App\Filament\Resources\GamePlayers\Widgets;

use App\Models\GameVisit;
use App\Services\Game\GameFunnel;
use Carbon\CarbonImmutable;
use Filament\Schemas\Components\Component;
use Filament\Widgets\StatsOverviewWidget;
use Filament\Widgets\StatsOverviewWidget\Stat;
use Illuminate\Support\HtmlString;

/**
 * Кой влиза в играта — и гостите. Отварянията и гост-стартовете идват от
 * game_visits (дневен хеш, без бисквитка), стартовете на регистрираните — от
 * game_sessions. „Уникални" = уникални за деня, сумирани по дни; същият гост
 * в два различни дни е двама, защото не го проследяваме между дните.
 */
class GameVisitsOverview extends StatsOverviewWidget
{
    protected ?string $pollingInterval = null;

    protected ?string $heading = 'Посещения на играта';

    protected ?string $description = 'Днес · 7 дни · 30 дни (софийско време). Гостите се броят по дневен хеш — уникални за деня, без бисквитка; гост, който после влезе в акаунта си, се брои и в двете. Опит = „Карай", рестарт или „Нова обиколка". Твоите отваряния и карания като админ не се броят.';

    /**
     * Filament draws an uncontained section as a grid with one automatic
     * column. The long description widened it to its full length on one line
     * and pushed the right half of the stats out of the page. A zero-width
     * block that grows to 100 % wraps instead.
     */
    public function getSectionContentComponent(): Component
    {
        return parent::getSectionContentComponent()
            ->description(new HtmlString(
                '<span style="display: block; width: 0; min-width: 100%">'.e($this->getDescription()).'</span>'
            ));
    }

    protected function getStats(): array
    {
        $now = CarbonImmutable::now('Europe/Sofia');
        $windows = [
            'Днес' => $now->startOfDay(),
            '7 дни' => $now->subDays(6)->startOfDay(),
            '30 дни' => $now->subDays(29)->startOfDay(),
        ];

        $funnel = app(GameFunnel::class);
        $counts = array_map(fn (CarbonImmutable $from): array => $funnel->counts($from->utc(), $now->utc()), $windows);

        $stats = [];
        foreach ($counts as $label => $windowCounts) {
            $stats[] = $this->windowStat($label, $windowCounts);
        }

        $stats[] = $this->funnelStat($counts['7 дни']);
        $stats[] = $this->actionsStat($windows['7 дни']->utc(), $now->utc());

        return $stats;
    }

    /**
     * W4.18's actions for the 7-day window, guests and players alike (the
     * recorder never stores the admin's): replays, shares, Story images,
     * clips with their outcome, photos, and pages left while the game loaded.
     * Rows, not people: how often each happens.
     */
    private function actionsStat(CarbonImmutable $from, CarbonImmutable $to): Stat
    {
        $kinds = [...GameVisit::ACTION_KINDS, GameVisit::KIND_SHARE];
        $rows = GameVisit::query()
            ->whereIn('kind', $kinds)
            ->whereBetween('created_at', [$from, $to])
            ->toBase()
            ->selectRaw('kind, COUNT(*) AS visits')
            ->groupBy('kind')
            ->get();
        $count = array_fill_keys($kinds, 0);
        foreach ($rows as $row) {
            $count[$row->kind] = (int) $row->visits;
        }

        $clips = [];
        foreach (GameVisit::CLIP_OUTCOMES as $outcome) {
            $clips[$outcome] = GameVisit::query()
                ->where('kind', GameVisit::KIND_CLIP)
                ->whereBetween('created_at', [$from, $to])
                ->where('data->outcome', $outcome)
                ->count();
        }

        return Stat::make(
            '7 дни: повторения и споделяне',
            "повторения {$count[GameVisit::KIND_REPLAY]} · споделяния {$count[GameVisit::KIND_SHARE]} · Story {$count[GameVisit::KIND_STORY]}"
            ." · клипове {$count[GameVisit::KIND_CLIP]} · снимки {$count[GameVisit::KIND_PHOTO]}"
        )
            ->description(
                "Клипове: споделени {$clips['shared']}, изтеглени {$clips['downloaded']}, неуспешни {$clips['failed']}."
                ." Затворили страницата, докато играта зарежда: {$count[GameVisit::KIND_ABANDON]}. Гости и регистрирани; без админа."
            )
            ->color(array_sum($count) > 0 ? 'success' : 'gray');
    }

    /**
     * Opened → started for everyone, then the steps only registered players
     * report (moved, end of sector 1, a lap, a valid lap). People, not
     * attempts: the question is how many got a result, not how often.
     *
     * @param  array<string, int>  $funnel  GameFunnel::counts() for the 7-day window
     */
    private function funnelStat(array $funnel): Stat
    {
        $openers = $funnel['guest_openers'] + $funnel['user_openers'];
        $starters = $funnel['guest_starters'] + $funnel['started'];

        return Stat::make('7 дни: фуния', "{$openers} отворили → {$starters} стартирали")
            ->description(
                "Регистрирани: {$funnel['started']} стартирали → {$funnel['moved']} потеглили → {$funnel['sector_one']} до С1 → "
                ."{$funnel['lapped']} с обиколка → {$funnel['valid']} с валидна. Гостите се виждат само до старта; без админа."
            )
            ->color($funnel['valid'] > 0 ? 'success' : 'gray');
    }

    /**
     * Built from the same GameFunnel counts as the funnel stat, so the two
     * cards never disagree (e.g. over the admin's own test runs).
     *
     * @param  array<string, int>  $funnel  GameFunnel::counts() for this window
     */
    private function windowStat(string $label, array $funnel): Stat
    {
        $guestVisitors = $funnel['guest_openers'];
        $userVisitors = $funnel['user_openers'];
        $openings = $funnel['views'];
        $mobileShare = $openings > 0 ? round($funnel['mobile_views'] / $openings * 100) : 0;

        $guestStarts = $funnel['guest_starts'];
        $userStarts = $funnel['sessions'];
        $userStarters = $funnel['started'];

        return Stat::make($label.': посетители', ($guestVisitors + $userVisitors).' ('.$guestVisitors.' гости · '.$userVisitors.' регистрирани)')
            ->description("{$openings} отваряния, {$mobileShare}% от телефон · опити: {$guestStarts} гости · {$userStarts} регистрирани ({$userStarters} души)")
            ->color($guestVisitors + $userVisitors > 0 ? 'success' : 'gray');
    }
}
