<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Http\Requests\PreviewGameLapRequest;
use App\Http\Requests\StoreGameLapRequest;
use App\Http\Requests\StoreGameRaceRequest;
use App\Services\Game\GameWeekPromo;
use App\Services\Game\LeaderboardService;
use App\Services\Game\RaceLeaderboardService;
use App\Services\Game\WeekTrackResolver;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class GameLeaderboardController extends Controller
{
    public function __construct(
        private readonly LeaderboardService $leaderboard,
        private readonly RaceLeaderboardService $raceLeaderboard,
        private readonly WeekTrackResolver $weekTrack,
        private readonly GameWeekPromo $promo,
    ) {}

    /**
     * Лилавите рекорди + топ класация за пистата. Публично (без вход): гостите
     * виждат лилавите времена за сравнение, но не записват. За пистата на
     * уикенда идва и седмичната класация — тя се нулира всеки уикенд и дава
     * на всекиго шанс да е №1. `race_top` е отделната класация „Състезание".
     *
     * `race_top` is one board (W3.4): `?race_level=novak&race_laps=1`, today's
     * champion · 3 when the query names none or an unknown one. `race_board`
     * echoes the key served, `race_boards` counts the ranked players of every
     * board so the page can offer the ones with somebody to beat.
     *
     * `official` is Чичо Падок (W3.6): the official ghost's lap and targets
     * (GameWeekPromo::officialTarget), null without a fair ghost.
     *
     * `total` is the board's size for „#N от M" (C4): every player with a
     * counted lap on the track, all-time (LeaderboardService::rankedUsers).
     */
    public function show(Request $request, string $track): JsonResponse
    {
        abort_unless(array_key_exists($track, (array) config('game.tracks', [])), 404);

        $user = $request->user();
        $board = $this->raceLeaderboard->resolveBoard($request->query('race_level'), $request->query('race_laps'));

        // In a gap week resolve() already returns the NEXT game track, with a
        // week_start in the future. Without the this_week check that track's
        // board would open on an empty „Тази седмица" tab instead of the
        // all-time times, right when the promo starts sending people there.
        $week = $this->weekTrack->resolve();
        $weekly = $week !== null && $week['this_week'] && $week['slug'] === $track
            ? $this->leaderboard->topLaps($track, $user, 10, $week['week_start'])
            : null;

        return response()->json([
            'bests' => $this->leaderboard->bests($track),
            'top' => $this->leaderboard->topLaps($track, $user),
            'total' => $this->leaderboard->rankedUsers($track),
            'weekly' => $weekly,
            'race_top' => $this->raceLeaderboard->topRaces($track, $board['level'], $board['laps'], $user),
            'race_board' => RaceLeaderboardService::boardKey($board['level'], $board['laps']),
            'race_boards' => $this->raceLeaderboard->boardCounts($track),
            'user_bests' => $user !== null
                ? $this->leaderboard->userBests($user, $track)
                : ['lap_ms' => null, 'sectors_ms' => [null, null, null]],
            'user_race_best_ms' => $user !== null
                ? $this->raceLeaderboard->userBestMs($user, $track, $board['level'], $board['laps'])
                : null,
            'authenticated' => $user !== null,
            'official' => $this->promo->officialTarget($track),
        ]);
    }

    /**
     * Сървърният дух на потребител за пистата — кадрите на най-добрата му
     * потвърдена обиколка, за дуелите „Карай срещу…". Публично: духът е
     * общностно съдържание, както класацията.
     */
    public function ghost(string $track, int $user): JsonResponse
    {
        abort_unless(array_key_exists($track, (array) config('game.tracks', [])), 404);

        $record = $this->leaderboard->ghostOf($user, $track);

        abort_if($record === null, 404);

        return response()->json([
            'v' => $record->sim_version,
            'lap_ms' => $record->lap_ms,
            'lap_ticks' => $record->lap_ticks,
            'frames' => $record->ghost_frames,
            'name' => $record->user->publicName(),
        ]);
    }

    /**
     * Задочният съперник в състезание: кадрите на най-доброто потвърдено
     * състезание на потребителя от гасенето до флага. Публично, както духът
     * на обиколката. Per board, like the leaderboard (`?race_level=&race_laps=`,
     * champion · 3 by default): a rival from another grid slot or lap count
     * would not line up with the race being driven.
     */
    public function raceGhost(Request $request, string $track, int $user): JsonResponse
    {
        abort_unless(array_key_exists($track, (array) config('game.tracks', [])), 404);

        $board = $this->raceLeaderboard->resolveBoard($request->query('race_level'), $request->query('race_laps'));
        $record = $this->raceLeaderboard->ghostOf($user, $track, $board['level'], $board['laps']);

        abort_if($record === null, 404);

        return response()->json([
            'v' => $record->sim_version,
            'rv' => $record->race_version,
            'level' => $record->level,
            'laps' => $record->laps,
            'race_ms' => $record->race_ms,
            'penalties' => $record->penalties,
            'total_ms' => $record->total_ms,
            'race_ticks' => $record->race_ticks,
            'frames' => $record->ghost_frames,
            'name' => $record->user->publicName(),
        ]);
    }

    /**
     * Какво би постигнало времето на гост, без да се записва. Гостът кара,
     * вижда „това е 3-то време в Падок" и чак тогава решава дали да влезе —
     * дотук обиколката му просто изчезваше.
     */
    public function preview(PreviewGameLapRequest $request): JsonResponse
    {
        $data = $request->validated();

        return response()->json(
            $this->leaderboard->preview($data['track'], (int) $data['lap_ms'])
        );
    }

    /**
     * Записва завършена квалификационна обиколка и връща какво е постигнала
     * (лилави полета, личен рекорд, позиция).
     */
    public function store(StoreGameLapRequest $request): JsonResponse
    {
        $data = $request->validated();

        /** @var array{0: int, 1: int, 2: int} $sectors */
        $sectors = array_map('intval', $data['sectors']);

        $result = $this->leaderboard->record(
            $request->user(),
            $data['track'],
            (int) $data['lap_ms'],
            $sectors,
            $data['trace'] ?? null,
            isset($data['sim_version']) ? (int) $data['sim_version'] : null,
        );

        return response()->json($result);
    }

    /**
     * Записва завършено състезание срещу ботовете (класация „Състезание") и
     * връща личния рекорд, позицията и обновената класация.
     */
    public function storeRace(StoreGameRaceRequest $request): JsonResponse
    {
        $data = $request->validated();

        return response()->json($this->raceLeaderboard->record(
            $request->user(),
            $data['track'],
            $request->level(),
            $request->laps(),
            (int) $data['race_ms'],
            (int) $data['penalties'],
            (int) $data['position'],
            $data['trace'],
            (int) $data['sim_version'],
            (int) $data['race_version'],
        ));
    }
}
