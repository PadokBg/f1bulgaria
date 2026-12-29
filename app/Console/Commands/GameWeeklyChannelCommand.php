<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Enums\ChannelPostKind;
use App\Models\GameWeek;
use App\Models\Race;
use App\Models\User;
use App\Services\Badges\BadgeService;
use App\Services\Game\GameWeekPromo;
use App\Services\Game\LeaderboardService;
use App\Services\Game\RaceLeaderboardService;
use App\Services\Game\WeekTrackResolver;
use App\Services\Telegram\ChannelQueue;
use App\Services\Telegram\Formatters\GameChallengeFormatter;
use Illuminate\Console\Command;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;

/**
 * Седмичното предизвикателство на играта в Telegram канала:
 *
 *   --mode=open  (четвъртък) „Пистата на седмицата: … — карай!"
 *   --mode=wrap  (понеделник) резултати: топ 3 + състезание + значка + дуел с победителя
 *
 * Каналният конвейер (ChannelQueue → publisher) е идемпотентен по
 * (kind, subject) — състезанието е subject-ът, така че повторно пускане не
 * дублира постове.
 *
 * The wrap reads only laps and races the server replay has VERIFIED: the
 * badge is permanent and the channel post public, and neither can be taken
 * back. A record still 'pending' (the queue worker down, as for 13 days once)
 * is on the site's boards, which can correct themselves, but never wins the
 * week here. A blocked player is on neither (GameLapRecord::scopeCounted).
 *
 * The same dedupe is why "open" must only post in the race's own week. The
 * resolver returns the NEXT game-track race even two weeks ahead; posting it
 * on the gap-week Thursday would burn the (kind, race) slot, and the real
 * race-week Thursday would then post nothing.
 *
 * In the off-season the resolver returns a rotation week instead. It has no
 * Race, so its subject is that week's game_weeks row (WeekTrackResolver::pin):
 * still one challenge and one results post per week. Race weeks stay keyed
 * by their Race, so the posts already queued keep their dedupe slot.
 */
class GameWeeklyChannelCommand extends Command
{
    protected $signature = 'game:weekly-channel
        {--mode=open : open (старт, четвъртък) или wrap (резултати, понеделник)}';

    protected $description = 'Поставя в каналната опашка поста на седмичното предизвикателство.';

    public function __construct(
        private readonly WeekTrackResolver $weekTrack,
        private readonly LeaderboardService $leaderboard,
        private readonly RaceLeaderboardService $races,
        private readonly GameWeekPromo $promo,
        private readonly ChannelQueue $queue,
        private readonly GameChallengeFormatter $formatter,
        private readonly BadgeService $badges,
    ) {
        parent::__construct();
    }

    public function handle(): int
    {
        if (! config('features.game')) {
            $this->line('Играта е изключена (features.game) — нищо за постване.');

            return self::SUCCESS;
        }

        $week = $this->weekTrack->resolve();

        if ($week === null) {
            $this->line('Няма писта на уикенда в календара — пропускам.');

            return self::SUCCESS;
        }

        $isRotation = $week['kind'] === WeekTrackResolver::KIND_ROTATION;
        $race = $isRotation ? null : Race::query()->find($week['race_id']);

        if (! $isRotation && $race === null) {
            $this->warn('Състезанието на седмицата липсва в базата.');

            return self::FAILURE;
        }

        // „Баку", not the catalogue's „Baku City Circuit": the same short
        // Bulgarian name the teaser, the preview mail and the digest use.
        $trackName = $this->promo->trackName($week['slug']);

        if ($this->option('mode') === 'wrap') {
            return $this->wrap($race, $week, $trackName);
        }

        if (! $this->isChallengeWindow($week, $race)) {
            $this->line("Не е седмицата на „{$trackName}“ (прозорец от {$week['week_start']->toDateString()} до старта) — пропускам.");

            return self::SUCCESS;
        }

        $body = $this->formatter->challenge(
            $trackName,
            $week['slug'],
            (bool) config('game.promo.desktop_hint', true),
            offSeason: $isRotation,
            tsolovHere: ! $isRotation && $this->isTsolovWeekend($week['slug']),
        );
        $outcome = $this->queue->enqueue($this->subject($week, $race), ChannelPostKind::GameChallenge, $body);
        $this->info("Стартов пост: {$outcome->value}.");

        return self::SUCCESS;
    }

    /**
     * @param  array{kind: 'race'|'rotation', slug: string, race_id: int|null, iso_week: string|null, week_start: Carbon, week_end: Carbon, this_week: bool}  $week
     */
    private function wrap(?Race $race, array $week, string $trackName): int
    {
        $top = $this->leaderboard->topLaps($week['slug'], null, 10, $week['week_start'], verifiedOnly: true);
        $raceWinner = $this->weeklyRaceWinner($week);

        // A week with races but no solo lap still has a result to post.
        if ($top->isEmpty() && $raceWinner === null) {
            $this->line('Никой не е карал тази седмица — без резултатен пост.');

            return self::SUCCESS;
        }

        // Значката на победителя (идемпотентно). Само за соло обиколката:
        // предизвикателството в четвъртък кани за обиколка, не за състезание.
        $winner = $this->badgeWinner($top);
        if ($winner !== null) {
            $this->badges->awardWeekWinner($winner);
        }

        $body = $this->formatter->results($trackName, $week['slug'], $top, $raceWinner);
        $outcome = $this->queue->enqueue($this->subject($week, $race), ChannelPostKind::GameResults, $body);
        $this->info("Резултатен пост: {$outcome->value}.");

        return self::SUCCESS;
    }

    /**
     * The challenge window: from the week's start (the resolver's
     * `this_week`) up to the race itself. The copy says „this weekend F1
     * races here", which is false both before the week opens and once the
     * race has started. A rotation week has no race; its window is the week.
     *
     * @param  array{week_end: Carbon, this_week: bool}  $week
     */
    private function isChallengeWindow(array $week, ?Race $race): bool
    {
        if (! $week['this_week']) {
            return false;
        }

        if ($race === null) {
            return Carbon::now()->lessThan($week['week_end']);
        }

        return $race->race_datetime_utc !== null
            && Carbon::now()->lessThan($race->race_datetime_utc);
    }

    /**
     * Does Formula 2 (and so Tsolov) race on the week's track this weekend?
     * Read from GameWeekPromo, the one place that answers it for the teaser
     * and the Tsolov page, so the post can never disagree with them.
     */
    private function isTsolovWeekend(string $slug): bool
    {
        $promo = $this->promo->current();

        return $promo !== null && $promo['slug'] === $slug && $promo['tsolov_here'];
    }

    /**
     * The ChannelQueue subject: the Race of a race week, the game_weeks row
     * of a rotation week (created on the first post that needs it).
     *
     * @param  array{kind: 'race'|'rotation', slug: string, iso_week: string|null, week_start: Carbon, week_end: Carbon}  $week
     * @return Race|GameWeek
     */
    private function subject(array $week, ?Race $race): Model
    {
        return $race ?? $this->weekTrack->pin($week);
    }

    /**
     * This week's best VERIFIED race-mode total, in the shape GameWeekPromo
     * gives the home teaser (the teaser may still show a pending race; the
     * public post waits for the replay). This week only: an all-time record
     * is not a result of the week. One board, the hardest with a verified
     * race this week (LB-7), named in the post.
     *
     * @param  array{slug: string, week_start: Carbon}  $week
     * @return array{user_id: int, name: string, total_ms: int, weekly: bool, laps: int, level: string, board_label: string}|null
     */
    private function weeklyRaceWinner(array $week): ?array
    {
        $board = $this->races->headlineBoard($week['slug'], $week['week_start'], verifiedOnly: true);

        if ($board === null) {
            return null;
        }

        $best = $this->races
            ->topRaces($week['slug'], $board['level'], $board['laps'], null, 1, $week['week_start'], verifiedOnly: true)
            ->first();

        return $best === null ? null : [
            'user_id' => $best['user_id'],
            'name' => $best['name'],
            'total_ms' => $best['total_ms'],
            'weekly' => true,
            'laps' => $board['laps'],
            'level' => $board['level'],
            'board_label' => $this->races->boardLabel($board['level'], $board['laps']),
        ];
    }

    /**
     * The fastest member on the weekly board who can hold the badge. An
     * admin's lap stays on the board (it seeds the week and the duel link),
     * but the badge rewards the community, so it goes to the next member.
     *
     * @param  Collection<int, array{user_id: int}>  $top
     */
    private function badgeWinner(Collection $top): ?User
    {
        $eligible = User::query()
            ->whereIn('id', $top->pluck('user_id'))
            ->where('is_admin', false)
            ->whereNull('banned_at')
            ->get()
            ->keyBy('id');

        $row = $top->first(fn (array $row): bool => $eligible->has($row['user_id']));

        return $row !== null ? $eligible->get($row['user_id']) : null;
    }
}
