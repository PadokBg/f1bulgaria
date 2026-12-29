<?php

declare(strict_types=1);

namespace App\Services\Newsletter;

use App\Models\GameLapRecord;
use App\Models\Race;
use App\Models\User;
use App\Services\Game\GameWeekPromo;
use App\Services\Game\LeaderboardService;
use App\Services\Game\RaceLeaderboardService;
use App\Services\Game\WeekTrackResolver;
use App\Support\AttributionLabel;
use App\Support\LapTime;
use App\Support\PublicName;
use Illuminate\Support\Carbon;

/**
 * The game's blocks inside the regular mails: one line in the Friday preview
 * and a short results block in the weekly digest.
 *
 * Blocks, never a separate send: the privacy policy names a closed list of
 * mails, and every extra campaign so far has been paid for in opt-outs.
 *
 * Track names, target times and links come from GameWeekPromo, the one
 * source every placement shares. What stays here is the mail-specific part:
 * everything is keyed on the mail's own race rather than on the resolver's
 * "current week" (a preview sent by hand with --race, or a digest catching up
 * on a late round, must talk about its own track), and the digest ranks the
 * whole week so each recipient can get their own line.
 *
 * Rows are the boards' own `counted()` scope, so a lap still waiting for the
 * server replay (verify_status 'pending' or 'error') can reach a digest the
 * same way it reaches the site board. Accepted on purpose: the site's rule is
 * „no penalty without evidence", the replay usually finishes within seconds
 * of the lap, and a verified-only mail would go blank whenever the queue
 * worker is down — which has happened.
 *
 * Laps in 'review' are the exception (W3.8): the server's own evidence says
 * they look like a bot, and a mail cannot be corrected afterwards. The site
 * board shows them at once; the digest leaves them out of the top 3, the
 * player count, every recipient's „#N от M" and the record line until
 * Йордан or the 48 h sweep decides — and it claims nothing they could make
 * false: no „no new times this week" or „no time yet" while one waits, and
 * no record holder whom one beats. It does say how many players' laps of the
 * week wait (`in_review`), without a name or a time, so the mail is open
 * about what it leaves out (LB-A30).
 */
class GameMailBlocks
{
    /** Enough rows to rank every weekly player; the whole game has a few dozen. */
    private const WEEKLY_BOARD_LIMIT = 200;

    private const TOP_ROWS = 3;

    public function __construct(
        private readonly GameWeekPromo $promo,
        private readonly LeaderboardService $laps,
        private readonly RaceLeaderboardService $races,
    ) {}

    /**
     * The Friday preview's game line: this weekend's track, if the game has it.
     *
     * @return array{track: string, url: string, target: string|null, first_time_free: bool, before_qualifying: bool, desktop_hint: bool}|null
     */
    public function preview(Race $race): ?array
    {
        $track = $this->promo->forTrack($race->jolpica_id);

        if ($track === null) {
            return null;
        }

        return [
            'track' => $track['name'],
            'url' => $this->mailUrl($track['slug'], 'preview', $race),
            'target' => $this->lapOrNull($track['target_ms']),
            'first_time_free' => $track['first_time_free'],
            'before_qualifying' => $race->qualifying_datetime_utc?->isFuture() ?? false,
            'desktop_hint' => $track['desktop_hint'],
        ];
    }

    /**
     * The digest's game block, the same for every recipient: the recapped
     * track's weekly top 3 and best race, and a link to the next track.
     * Pass the result through forRecipient() before handing it to a mail.
     *
     * @return array{
     *     track: string|null, url: string|null, target: string|null,
     *     top: array<int, array{position: int, name: string, lap: string}>,
     *     players: int,
     *     in_review: int,
     *     race_winner: array{name: string, total: string, level: string, laps: int, board_label: string}|null,
     *     record: array{name: string, lap: string}|null,
     *     first_time_free: bool,
     *     next: array{track: string, url: string}|null,
     *     desktop_hint: bool,
     *     you: null,
     *     standings: array<int, array{position: int, lap: string}>,
     * }|null
     */
    public function digest(Race $race, ?Race $nextRace): ?array
    {
        $track = $this->promo->forTrack($race->jolpica_id);
        $next = $nextRace !== null ? $this->promo->forTrack($nextRace->jolpica_id) : null;

        if ($track === null && $next === null) {
            return null;
        }

        $block = [
            'track' => null,
            'url' => null,
            'target' => null,
            'top' => [],
            'players' => 0,
            'in_review' => 0,
            'race_winner' => null,
            'record' => null,
            'first_time_free' => false,
            // Campaign of the recapped race, not the next one: the label
            // names the send, the `track` parameter names the destination.
            'next' => $next !== null
                ? ['track' => $next['name'], 'url' => $this->mailUrl($next['slug'], 'digest', $race)]
                : null,
            'desktop_hint' => (bool) config('game.promo.desktop_hint', true),
            'you' => null,
            'standings' => [],
        ];

        if ($track === null) {
            return $block;
        }

        $slug = $track['slug'];
        $weekStart = $this->weekStart($race);
        $board = $this->laps->topLaps($slug, null, self::WEEKLY_BOARD_LIMIT, $weekStart, excludeReview: true)->values();

        $block['track'] = $track['name'];
        $block['url'] = $this->mailUrl($slug, 'digest', $race);
        $block['target'] = $this->lapOrNull($track['target_ms']);
        $block['players'] = $board->count();
        $block['top'] = $board->take(self::TOP_ROWS)
            ->map(fn (array $row, int $index): array => [
                'position' => $index + 1,
                'name' => PublicName::short($row['name']),
                'lap' => LapTime::format($row['lap_ms']),
            ])
            ->all();
        $block['standings'] = $board
            ->mapWithKeys(fn (array $row, int $index): array => [
                $row['user_id'] => ['position' => $index + 1, 'lap' => LapTime::format($row['lap_ms'])],
            ])
            ->all();
        // Players, not laps: the board ranks one time per player, so two
        // flagged laps of one player are one time the mail leaves out.
        $block['in_review'] = GameLapRecord::query()
            ->counted()
            ->inReview()
            ->where('track_slug', $slug)
            ->where('created_at', '>=', $weekStart)
            ->distinct()
            ->count('user_id');

        // A separate line from the solo board: race rows are totals from the
        // grid with penalties and would sit meaninglessly next to one-lap
        // times. One board only, the hardest this week (LB-7), named in the
        // line: a 1-lap Новак sprint is never passed off as a 3-lap race.
        $raceBoard = $this->races->headlineBoard($slug, $weekStart);
        $bestRace = $raceBoard !== null
            ? $this->races->topRaces($slug, $raceBoard['level'], $raceBoard['laps'], null, 1, $weekStart)->first()
            : null;
        $block['race_winner'] = $bestRace !== null && $raceBoard !== null
            ? [
                'name' => PublicName::short($bestRace['name']),
                'total' => LapTime::format($bestRace['total_ms']),
                'level' => $raceBoard['level'],
                'laps' => $raceBoard['laps'],
                'board_label' => $this->races->boardLabel($raceBoard['level'], $raceBoard['laps']),
            ]
            : null;

        // A week whose only laps wait in review is not a quiet week: the
        // block then says nothing about the solo board (no top, no record).
        if ($board->isEmpty() && $this->laps->topLaps($slug, null, 1, $weekStart)->isEmpty()) {
            // A quiet week still has something to say: who holds the track,
            // or that the first valid time is still up for grabs.
            $leader = $this->laps->topLaps($slug, null, 1)->first();
            $cleanLeader = $leader !== null ? $this->laps->topLaps($slug, null, 1, excludeReview: true)->first() : null;

            $block['record'] = $leader !== null && $cleanLeader !== null && $cleanLeader['lap_ms'] === $leader['lap_ms']
                ? ['name' => PublicName::short($cleanLeader['name']), 'lap' => LapTime::format($cleanLeader['lap_ms'])]
                : null;
            $block['first_time_free'] = $leader === null;
        }

        return $block;
    }

    /**
     * The digest block as one recipient sees it: their own weekly result
     * when they drove, and never the per-user standings of everyone else.
     *
     * @param  array<string, mixed>|null  $block  the result of digest()
     * @return array<string, mixed>|null
     */
    public function forRecipient(?array $block, ?User $user): ?array
    {
        if ($block === null) {
            return null;
        }

        $mine = $user !== null ? ($block['standings'][$user->id] ?? null) : null;

        unset($block['standings']);

        $block['you'] = $mine !== null
            ? ['lap' => $mine['lap'], 'position' => $mine['position'], 'of' => $block['players']]
            : null;

        return $block;
    }

    /**
     * Mails are an external entry point, so the link carries UTM parameters
     * (internal placements use `src`). Nothing in it identifies the recipient:
     * the campaign names the send („baku-2026"), the source names the mail.
     */
    private function mailUrl(string $slug, string $source, Race $race): string
    {
        $query = ['utm_source' => $source, 'utm_medium' => 'email'];
        $campaign = AttributionLabel::normalize(
            ($race->jolpica_id ?: 'round-'.$race->round).'-'.($race->race_datetime_utc ?? now())->year,
            64,
        );

        if ($campaign !== null) {
            $query['utm_campaign'] = $campaign;
        }

        return $this->promo->url($slug, $query);
    }

    /** The same week the site board and the channel posts use for this race. */
    private function weekStart(Race $race): Carbon
    {
        return Carbon::instance($race->race_datetime_utc ?? now())
            ->subDays(WeekTrackResolver::WEEK_LEAD_DAYS)
            ->startOfDay();
    }

    private function lapOrNull(?int $ms): ?string
    {
        return $ms !== null ? LapTime::format($ms) : null;
    }
}
