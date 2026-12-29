<?php

declare(strict_types=1);

namespace App\Services\Game;

use App\Jobs\ValidateGameRaceJob;
use App\Models\GameRaceRecord;
use App\Models\User;
use App\Support\PublicName;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;

/**
 * Класацията „Състезание": най-доброто общо време (чисто време + наказанията
 * за излизане или удар) на всеки потребител за пистата. Отделна от обиколките „Сам на
 * пистата" — трафикът и стартът от решетката правят времената несравними.
 *
 * Since W3.4 every race sits on one board per (track, level, laps): a 1-lap
 * Новак sprint from P2 and a 3-lap Шампион race from P6 never share a
 * ranking (owner answer 18.10: ranking per level). A board key is
 * "{level}-{laps}", e.g. "champion-3"; the boards come hardest first from
 * config('game.race.levels') × config('game.race.formats').
 */
class RaceLeaderboardService
{
    public function __construct(private readonly GameAccess $access) {}

    /**
     * Every board, hardest first (LB-7): Шампион · Пълно, Шампион · Спринт,
     * Пилот · Пълно, Пилот · Спринт, Новак · Пълно, Новак · Спринт.
     *
     * @return list<array{level: string, laps: int}>
     */
    public function boards(): array
    {
        $boards = [];

        foreach (array_keys((array) config('game.race.levels', [])) as $level) {
            foreach ((array) config('game.race.formats', []) as $laps) {
                $boards[] = ['level' => (string) $level, 'laps' => (int) $laps];
            }
        }

        return $boards;
    }

    /** "champion-3": the key the API and the page use for a board. */
    public static function boardKey(string $level, int $laps): string
    {
        return "{$level}-{$laps}";
    }

    /**
     * The board a request names. A missing or unknown part falls back to
     * today's race (champion · 3), so an older page keeps its board; the
     * response echoes the key it served.
     *
     * @return array{level: string, laps: int}
     */
    public function resolveBoard(mixed $level, mixed $laps): array
    {
        $laps = filter_var($laps, FILTER_VALIDATE_INT);

        return [
            'level' => $this->isLevel($level) ? $level : GameRaceRecord::DEFAULT_LEVEL,
            'laps' => is_int($laps) && $this->isFormat($laps) ? $laps : GameRaceRecord::DEFAULT_LAPS,
        ];
    }

    public function isLevel(mixed $level): bool
    {
        return is_string($level) && array_key_exists($level, (array) config('game.race.levels', []));
    }

    public function isFormat(int $laps): bool
    {
        return in_array($laps, array_map('intval', (array) config('game.race.formats', [])), true);
    }

    /** „Шампион, 3 обиколки" / „Новак, 1 обиколка": the board in public copy. */
    public function boardLabel(string $level, int $laps): string
    {
        $name = (string) (((array) config('game.race.levels', []))[$level] ?? $level);

        return $name.', '.$laps.' '.($laps === 1 ? 'обиколка' : 'обиколки');
    }

    /**
     * Топ N потребители по най-добро общо време на един борд. $since limits
     * the board to races driven from that moment on (the weekend challenge).
     *
     * @return Collection<int, array{user_id: int, name: string, total_ms: int, is_you: bool, has_ghost: bool}>
     */
    public function topRaces(
        string $trackSlug,
        string $level,
        int $laps,
        ?User $viewer = null,
        int $limit = 10,
        ?Carbon $since = null,
        bool $verifiedOnly = false,
    ): Collection {
        $rows = GameRaceRecord::query()
            ->counted()
            ->onBoard($level, $laps)
            ->where('game_race_records.track_slug', $trackSlug)
            ->when($since !== null, fn ($query) => $query->where('game_race_records.created_at', '>=', $since))
            ->when($verifiedOnly, fn ($query) => $query->where('game_race_records.verify_status', 'verified'))
            ->join('users', 'users.id', '=', 'game_race_records.user_id')
            ->groupBy('game_race_records.user_id', 'users.name')
            ->selectRaw('game_race_records.user_id, users.name, MIN(total_ms) as total_ms')
            ->orderByRaw('MIN(total_ms)')
            ->limit($limit)
            ->get();

        // For the shown rows only, as on the lap board (LeaderboardService).
        $withGhosts = GameRaceRecord::query()
            ->counted()
            ->onBoard($level, $laps)
            ->where('track_slug', $trackSlug)
            ->whereIn('user_id', $rows->pluck('user_id'))
            ->whereNotNull('ghost_frames')
            ->distinct()
            ->pluck('user_id')
            ->map(fn ($id): int => (int) $id)
            ->all();

        return $rows->map(fn (GameRaceRecord $row): array => [
            'user_id' => (int) $row->user_id,
            // Boards show „Иван П.", never the full users.name (owner decision 23.09).
            'name' => PublicName::short((string) $row->name),
            'total_ms' => (int) $row->total_ms,
            'is_you' => $viewer !== null && (int) $row->user_id === $viewer->id,
            'has_ghost' => in_array((int) $row->user_id, $withGhosts, true),
        ]);
    }

    /**
     * The hardest board with at least one counted race (LB-7), for the
     * promos, the mails and the Monday wrap: one race line each, and it must
     * not rank a 1-lap Новак sprint against a 3-lap Шампион race. $since and
     * $verifiedOnly filter the same way topRaces() does, so a non-null
     * board always has a first row there. null when every board is empty.
     *
     * @return array{level: string, laps: int}|null
     */
    public function headlineBoard(string $trackSlug, ?Carbon $since = null, bool $verifiedOnly = false): ?array
    {
        $present = GameRaceRecord::query()
            ->counted()
            ->where('track_slug', $trackSlug)
            ->when($since !== null, fn ($query) => $query->where('created_at', '>=', $since))
            ->when($verifiedOnly, fn ($query) => $query->where('verify_status', 'verified'))
            ->distinct()
            ->get(['level', 'laps'])
            ->map(fn (GameRaceRecord $row): string => self::boardKey((string) $row->level, (int) $row->laps))
            ->all();

        foreach ($this->boards() as $board) {
            if (in_array(self::boardKey($board['level'], $board['laps']), $present, true)) {
                return $board;
            }
        }

        return null;
    }

    /**
     * Ranked players per board key, every board hardest first, zeros
     * included: the page's board chooser („Новак · Спринт (4)").
     *
     * @return array<string, int>
     */
    public function boardCounts(string $trackSlug): array
    {
        $counts = [];

        foreach ($this->boards() as $board) {
            $counts[self::boardKey($board['level'], $board['laps'])] = 0;
        }

        GameRaceRecord::query()
            ->counted()
            ->where('track_slug', $trackSlug)
            ->groupBy('level', 'laps')
            ->selectRaw('level, laps, COUNT(DISTINCT user_id) as players')
            ->get()
            ->each(function (GameRaceRecord $row) use (&$counts): void {
                $key = self::boardKey((string) $row->level, (int) $row->laps);

                if (array_key_exists($key, $counts)) {
                    $counts[$key] = (int) $row->players;
                }
            });

        return $counts;
    }

    /**
     * Най-доброто състезание С кадри на потребителя за пистата и борда —
     * задочният съперник за „Състезавай се срещу". A ghost is board-bound: a
     * P6 start in a 3-lap race is no rival for a P2 sprint.
     */
    public function ghostOf(int $userId, string $trackSlug, string $level, int $laps): ?GameRaceRecord
    {
        // Изричен списък колони: input_trace (стотици KB) не трябва на отговора.
        return GameRaceRecord::query()
            ->counted()
            ->onBoard($level, $laps)
            ->with('user:id,name')
            ->where('user_id', $userId)
            ->where('track_slug', $trackSlug)
            ->whereNotNull('ghost_frames')
            ->orderBy('total_ms')
            ->orderByDesc('id')
            ->first(['id', 'user_id', 'sim_version', 'race_version', 'level', 'laps', 'race_ms', 'penalties', 'total_ms', 'race_ticks', 'ghost_frames']);
    }

    /** Най-доброто общо време на потребителя за пистата и борда, в милисекунди. */
    public function userBestMs(User $user, string $trackSlug, string $level, int $laps): ?int
    {
        $value = GameRaceRecord::query()
            ->counted()
            ->onBoard($level, $laps)
            ->where('track_slug', $trackSlug)
            ->where('user_id', $user->id)
            ->min('total_ms');

        return $value !== null ? (int) $value : null;
    }

    /**
     * Записва завършено състезание (pending до преиграването) и връща
     * личния рекорд, позицията и обновената класация на неговия борд.
     *
     * @return array{total_ms: int, personal_best: bool, rank: int, user_best_ms: int|null, board: string, top: Collection<int, array{user_id: int, name: string, total_ms: int, is_you: bool, has_ghost: bool}>}
     */
    public function record(
        User $user,
        string $trackSlug,
        string $level,
        int $laps,
        int $raceMs,
        int $penalties,
        int $position,
        string $trace,
        int $simVersion,
        int $raceVersion,
    ): array {
        $bestBefore = $this->userBestMs($user, $trackSlug, $level, $laps);
        $totalMs = $raceMs + $penalties * (int) config('game.race.penalty_ms', 5000);

        $record = GameRaceRecord::create([
            'user_id' => $user->id,
            'track_slug' => $trackSlug,
            'level' => $level,
            'laps' => $laps,
            'race_ms' => $raceMs,
            'penalties' => $penalties,
            'total_ms' => $totalMs,
            'position' => $position,
            'input_trace' => $trace,
            'sim_version' => $simVersion,
            'race_version' => $raceVersion,
            'verify_status' => 'pending',
            // As for laps: an admin's race from before the opening.
            'driven_locked' => $this->access->isAnnounced(),
        ]);

        ValidateGameRaceJob::dispatch($record->id)->afterCommit();

        return [
            'total_ms' => $totalMs,
            'personal_best' => $bestBefore === null || $totalMs <= $bestBefore,
            'rank' => $this->rankOf($trackSlug, $level, $laps, $user),
            'user_best_ms' => $this->userBestMs($user, $trackSlug, $level, $laps),
            'board' => self::boardKey($level, $laps),
            'top' => $this->topRaces($trackSlug, $level, $laps, $user),
        ];
    }

    /** Позицията на потребителя в борда (по неговото най-добро време там). */
    private function rankOf(string $trackSlug, string $level, int $laps, User $user): int
    {
        $userBest = $this->userBestMs($user, $trackSlug, $level, $laps);

        if ($userBest === null) {
            return 1;
        }

        $ahead = GameRaceRecord::query()
            ->counted()
            ->onBoard($level, $laps)
            ->where('track_slug', $trackSlug)
            ->where('user_id', '!=', $user->id)
            ->groupBy('user_id')
            ->havingRaw('MIN(total_ms) < ?', [$userBest])
            ->get(['user_id'])
            ->count();

        return $ahead + 1;
    }
}
