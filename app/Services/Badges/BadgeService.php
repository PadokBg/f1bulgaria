<?php

declare(strict_types=1);

namespace App\Services\Badges;

use App\Models\Badge;
use App\Models\GameLapRecord;
use App\Models\Prediction;
use App\Models\Race;
use App\Models\Season;
use App\Models\User;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Log;

/**
 * Присъжда значки на потребителите според представянето им в прогнозите.
 * Идемпотентен — повторно присъждане на същата значка се игнорира.
 */
class BadgeService
{
    /**
     * Canonical badge definitions. They reach the database only through
     * syncDefinitions(): the sync_badge_definitions migration and
     * padok:backfill-badges. A migration runs once per database, so a later
     * change here (a new badge, a rename) needs its own migration that calls
     * syncDefinitions() again.
     *
     * @var array<string, array{name:string, description:string, icon:string}>
     */
    public const DEFINITIONS = [
        'first-prediction' => [
            'name' => 'Дебют',
            'description' => 'Подаде първата си прогноза.',
            'icon' => 'heroicon-o-flag',
        ],
        'perfect-podium' => [
            'name' => 'Перфектен подиум',
            'description' => 'Позна точно тримата на подиума в едно състезание.',
            'icon' => 'heroicon-o-trophy',
        ],
        'high-scorer' => [
            'name' => 'Снайперист',
            'description' => 'Събра 45+ точки от едно състезание.',
            'icon' => 'heroicon-o-bolt',
        ],
        'pole-master' => [
            'name' => 'Господар на pole-а',
            'description' => 'Позна pole позицията в 5 състезания за сезона.',
            'icon' => 'heroicon-o-star',
        ],
        'streak-3' => [
            'name' => 'Постоянство',
            'description' => 'Подаде прогноза в 3 поредни кръга.',
            'icon' => 'heroicon-o-fire',
        ],
        'season-champion' => [
            'name' => 'Шампион на сезона',
            'description' => 'Завърши №1 в класирането на прогнозите за сезона.',
            'icon' => 'heroicon-o-trophy',
        ],

        // ── Играта ──────────────────────────────────────────────────────
        'game-first-lap' => [
            'name' => 'Първа обиколка',
            'description' => 'Записа първото си потвърдено време в играта.',
            'icon' => 'heroicon-o-clock',
        ],
        // Renamed in W3.6 (owner answer D7-4): the official ghost is „Чичо
        // Падок“. The slug stays, so badges already held keep their row;
        // 2026_11_04 sync_badge_definitions_for_chicho_padok renames the row.
        'game-beat-official' => [
            'name' => 'По-бърз от Чичо Падок',
            'description' => 'Изпревари Чичо Падок, официалния дух на играта, на някоя писта.',
            'icon' => 'heroicon-o-sparkles',
        ],
        'game-five-tracks' => [
            'name' => 'Пет писти',
            'description' => 'Потвърдени времена на пет различни писти.',
            'icon' => 'heroicon-o-map',
        ],
        'game-all-tracks' => [
            'name' => 'Клуб 24',
            'description' => 'Потвърдено време на всяка писта от календара.',
            'icon' => 'heroicon-o-globe-europe-africa',
        ],
        'game-track-record' => [
            'name' => 'Лилаво',
            'description' => 'Държа рекорда на цяла писта в играта.',
            'icon' => 'heroicon-o-bolt',
        ],
        'game-week-winner' => [
            'name' => 'Победител на седмицата',
            'description' => 'Спечели седмичното предизвикателство на пистата на уикенда.',
            'icon' => 'heroicon-o-trophy',
        ],
    ];

    /**
     * Прагът е сверен с текущата схема (виж config/predictions.php):
     * максимумът е 78 т. (58 подиум + 20 бонуси), а без нито една точна
     * позиция таванът е 35. 45 иска поне една точна позиция + силни бонуси —
     * рядко, но постижимо. Старият праг 60 беше от схемата с максимум 98.
     */
    private const HIGH_SCORE_THRESHOLD = 45;

    private const POLE_MASTER_THRESHOLD = 5;

    /** The game's badges stay hidden while the game is closed to the visitor (GameAccess). */
    public static function isGameBadge(string $slug): bool
    {
        return str_starts_with($slug, 'game-');
    }

    /**
     * Upserts DEFINITIONS into the badges table by slug.
     *
     * Production deploys run migrations but never seeders, and award() can
     * only attach a badge whose row exists — so a definition that lives only
     * in code is a badge nobody can ever earn (prod had 5 of 12 rows for
     * seven weeks). Name, description and icon follow the code; rows that are
     * not in DEFINITIONS and existing awards are left alone.
     *
     * @return int how many definitions were missing and have been created
     */
    public function syncDefinitions(): int
    {
        $created = 0;

        foreach (self::DEFINITIONS as $slug => $definition) {
            $badge = Badge::query()->updateOrCreate(
                ['slug' => $slug],
                [
                    'name' => $definition['name'],
                    'description' => $definition['description'],
                    'icon' => $definition['icon'],
                ],
            );

            if ($badge->wasRecentlyCreated) {
                $created++;
            }
        }

        return $created;
    }

    /**
     * Оценява значките за всички участници в дадено състезание (вика се след
     * точкуване). Връща броя новоприсъдени значки.
     */
    public function evaluateForRace(Race $race): int
    {
        $awarded = 0;
        $predictions = $race->predictions()->with('score')->get();

        foreach ($predictions as $prediction) {
            $user = $prediction->user;

            $awarded += $this->award($user, 'first-prediction');

            if ($this->isPerfectPodium($prediction)) {
                $awarded += $this->award($user, 'perfect-podium');
            }

            if (($prediction->score?->points ?? 0) >= self::HIGH_SCORE_THRESHOLD) {
                $awarded += $this->award($user, 'high-scorer');
            }

            if ($this->correctPoleCount($user, $race->season_id) >= self::POLE_MASTER_THRESHOLD) {
                $awarded += $this->award($user, 'pole-master');
            }

            $awarded += $this->awardStreak($user, $race);
        }

        return $awarded;
    }

    /**
     * „Дебют“ веднага при първата прогноза — не чак при неделния синхрон.
     * Значката е обратна връзка за действието; три дни закъснение я обезсмисля.
     */
    public function awardDebut(User $user): int
    {
        return $this->award($user, 'first-prediction');
    }

    /**
     * Поредни кръгове с подадена прогноза, броено назад от $endRound.
     * Мери постоянството — механиката, която решава класирането за наградите.
     */
    public function predictionStreak(User $user, int $seasonId, int $endRound): int
    {
        $rounds = Prediction::query()
            ->where('predictions.user_id', $user->id)
            ->join('races', 'races.id', '=', 'predictions.race_id')
            ->where('races.season_id', $seasonId)
            ->pluck('races.round')
            ->flip();

        $streak = 0;

        while ($rounds->has($endRound - $streak)) {
            $streak++;
        }

        return $streak;
    }

    /**
     * „Постоянство“ при серия от 3 — вика се при подаване на прогноза и от
     * evaluateForRace (за наваксване назад).
     */
    public function awardStreak(User $user, Race $race): int
    {
        if ($race->round === null) {
            return 0;
        }

        if ($this->predictionStreak($user, $race->season_id, $race->round) < 3) {
            return 0;
        }

        return $this->award($user, 'streak-3');
    }

    /**
     * Присъжда значка "Шампион на сезона" на водача в класирането.
     */
    public function awardSeasonChampion(Season $season, User $champion): int
    {
        return $this->award($champion, 'season-champion');
    }

    /**
     * Значките от играта — вика се от ValidateGameLapJob СЛЕД успешна
     * валидация: отхвърлена от преиграването обиколка не бива да е раздала
     * значки, които няма как да се върнат.
     *
     * Only a 'verified' lap earns anything. A lap in 'review' (W3.8) is on
     * the boards already, but its badges wait for Йордан's „Одобри“ or the
     * 48 h game:review-sweep, which call this again: a badge is never
     * revoked, and „Отхвърли“ must leave nothing behind. The same rule keeps
     * the user's other laps in review out of the track counts below.
     */
    public function evaluateForGameLap(GameLapRecord $record): int
    {
        $user = $record->user;

        if (
            $user === null
            || $record->sim_version !== (int) config('game.sim_version', 3)
            || $record->verify_status !== 'verified'
            // An admin's lap from before the opening earns nothing: badges are
            // public on the profile and never revoked.
            || $record->driven_locked
        ) {
            return 0;
        }

        $awarded = $this->award($user, 'game-first-lap');

        // По-бърз от Чичо Падок (официалния дух, lapMs = Сребро) за тази писта.
        $ghostPath = public_path("game-ghosts/{$record->track_slug}.json");
        if (file_exists($ghostPath)) {
            try {
                $ghost = json_decode((string) file_get_contents($ghostPath), true, 8, JSON_THROW_ON_ERROR);
                if (is_numeric($ghost['lapMs'] ?? null) && $record->lap_ms < (int) $ghost['lapMs']) {
                    $awarded += $this->award($user, 'game-beat-official');
                }
            } catch (\JsonException) {
                // Повреден файл на духа — значката просто изчаква.
            }
        }

        $tracksPlayed = GameLapRecord::query()
            ->counted()
            ->notInReview()
            ->where('driven_locked', false)
            ->where('user_id', $user->id)
            ->distinct()
            ->count('track_slug');

        if ($tracksPlayed >= 5) {
            $awarded += $this->award($user, 'game-five-tracks');
        }
        if ($tracksPlayed >= count((array) config('game.tracks', []))) {
            $awarded += $this->award($user, 'game-all-tracks');
        }

        // Рекордът на пистата (лилаво): никой counted не е по-бърз.
        if ($this->trackRecordMs($record->track_slug) === $record->lap_ms) {
            $awarded += $this->award($user, 'game-track-record');
        }

        return $awarded;
    }

    /**
     * game-track-record for the verified laps that hold the track record
     * now. Called when a faster lap leaves the boards: „Отхвърли“ in the
     * review, or the replay rejecting a lap that counted while it was
     * pending. While that lap counted, every slower lap verified meanwhile
     * failed the record check above and nothing would look at it again.
     *
     * Only the holder at this moment, never "whoever held it in between":
     * badges are never revoked, so the rule stays the one evaluateForGameLap
     * applies. A holder that is not verified yet gets its turn when it is.
     *
     * @return int how many badges were newly awarded
     */
    public function awardTrackRecordHolders(string $trackSlug): int
    {
        $recordMs = $this->trackRecordMs($trackSlug);

        if ($recordMs === null) {
            return 0;
        }

        $awarded = 0;

        // Ties hold the record together, as they do in evaluateForGameLap.
        // Without the trace and the frames: hundreds of KB a row, unused here.
        $holders = GameLapRecord::query()
            ->counted()
            ->where('track_slug', $trackSlug)
            ->where('lap_ms', $recordMs)
            ->where('verify_status', 'verified')
            ->where('driven_locked', false)
            ->with('user')
            ->get(['id', 'user_id']);

        foreach ($holders as $lap) {
            if ($lap->user !== null) {
                $awarded += $this->award($lap->user, 'game-track-record');
            }
        }

        return $awarded;
    }

    /** The track's record on the boards (counted(): review and pending included). */
    private function trackRecordMs(string $trackSlug): ?int
    {
        // While the game is locked counted() lets the admins' locked laps in.
        // They hold no record here: a player's lap leaving review in those
        // days gets this one look at its badge.
        $best = GameLapRecord::query()
            ->counted()
            ->where('driven_locked', false)
            ->where('track_slug', $trackSlug)
            ->min('lap_ms');

        return $best !== null ? (int) $best : null;
    }

    /** Победителят в седмичното предизвикателство (game:weekly-wrap). */
    public function awardWeekWinner(User $user): int
    {
        return $this->award($user, 'game-week-winner');
    }

    /**
     * Присъжда значка ако потребителят още я няма. Връща 1 при ново присъждане.
     */
    private function award(User $user, string $slug): int
    {
        $badge = Badge::query()->where('slug', $slug)->first();

        if ($badge === null) {
            // Not a normal "nothing to award": the definition never reached
            // the database, so this badge cannot be earned by anyone until
            // syncDefinitions() runs (migrate or padok:backfill-badges).
            Log::warning('Badge award skipped: no badges row for the slug.', [
                'slug' => $slug,
                'user_id' => $user->id,
            ]);

            return 0;
        }

        if ($user->badges()->where('badges.id', $badge->id)->exists()) {
            return 0;
        }

        try {
            $user->badges()->attach($badge->id, ['awarded_at' => Carbon::now()]);
        } catch (UniqueConstraintViolationException) {
            // Another process awarded it between the look and the insert (the
            // queue worker and an approval of the same player's other lap).
            // The player has it; the caller goes on with the next badge.
            return 0;
        }

        return 1;
    }

    private function isPerfectPodium(Prediction $prediction): bool
    {
        $breakdown = $prediction->score?->breakdown_json ?? [];
        $rules = config('predictions.scoring.exact');

        return ($breakdown['p1'] ?? 0) === $rules['p1']
            && ($breakdown['p2'] ?? 0) === $rules['p2']
            && ($breakdown['p3'] ?? 0) === $rules['p3'];
    }

    private function correctPoleCount(User $user, int $seasonId): int
    {
        return Prediction::query()
            ->where('predictions.user_id', $user->id)
            ->join('races', 'races.id', '=', 'predictions.race_id')
            ->where('races.season_id', $seasonId)
            ->whereColumn('predictions.pole_driver_id', 'races.pole_driver_id')
            ->whereNotNull('races.pole_driver_id')
            ->count();
    }
}
