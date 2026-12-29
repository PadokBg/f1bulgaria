<?php

declare(strict_types=1);

namespace App\Services\Quiz;

use App\Models\QuizAttempt;
use App\Models\QuizQuestion;
use App\Models\User;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * Прогресът на потребител в куиза: история на опитите и „покорени“ въпроси.
 *
 * Точките са БРОЯТ различни въпроси, отговорени вярно поне веднъж — не сборът
 * от опитите. Верните отговори се показват след submit, затова сбор от опити
 * би се фармил с повтаряне. Така таванът расте само когато в базата влязат
 * нови въпроси, което е и причината човек да се върне.
 */
class QuizProgressService
{
    /**
     * Записва предадените отговори при правило „един опит на въпрос",
     * точка: всеки отговор — верен или грешен — изразходва въпроса завинаги.
     * Прегледът след предаване разкрива верните отговори, така че какъвто и
     * да е повторен опит би бил преписване, не знание. Точки идват само от
     * нови въпроси.
     *
     * Избраният отговор се пази до изхода му: без него грешен ключ не може да
     * се преоцени по-късно.
     *
     * @param  array<int, array{id: int, chosen_option: int|null, is_correct: bool}>  $review  Прегледът от QuizScoringService.
     * @return array{points: int, previously_answered: array<int, int>} НОВИТЕ точки от това предаване и id-тата,
     *                                                                  отговорени още преди него — те не носят нищо.
     */
    public function record(User $user, array $review): array
    {
        if ($review === []) {
            return ['points' => 0, 'previously_answered' => []];
        }

        $score = count(array_filter($review, fn (array $row) => $row['is_correct']));

        return DB::transaction(function () use ($user, $review, $score): array {
            QuizAttempt::create([
                'user_id' => $user->id,
                'score' => $score,
                'total' => count($review),
            ]);

            $now = Carbon::now();

            $answeredIds = $user->answeredQuizQuestions()
                ->whereIn('quiz_questions.id', array_column($review, 'id'))
                ->pluck('quiz_questions.id')
                ->map(fn (mixed $id): int => (int) $id)
                ->all();

            $points = 0;

            foreach ($review as $row) {
                // Отговорен въпрос е отговорен ЗАВИНАГИ — верен или грешен,
                // втори опит няма (прегледът разкрива отговорите). Повторно
                // предаване (стар таб, гост, влязъл по средата) не носи точка.
                if (in_array($row['id'], $answeredIds, true)) {
                    continue;
                }

                $user->answeredQuizQuestions()->attach($row['id'], [
                    'answered_at' => $now,
                    'first_correct_at' => $row['is_correct'] ? $now : null,
                    'chosen_option' => $row['chosen_option'],
                ]);

                $points += $row['is_correct'] ? 1 : 0;
            }

            return ['points' => $points, 'previously_answered' => $answeredIds];
        });
    }

    /**
     * Статистика за таблото на куиза. При гост връща само общия брой въпроси.
     *
     * Нарочно без броене на опити и „най-добър резултат": куизът е седмичен —
     * отговаряш, събираш точки и чакаш новите въпроси. Историята на опитите
     * остава в quiz_attempts като данни, но не е част от играта.
     *
     * @return array{points:int, available:int}
     */
    public function statsFor(?User $user): array
    {
        $available = QuizQuestion::query()->active()->count();

        if ($user === null) {
            return ['points' => 0, 'available' => $available];
        }

        // Само активни въпроси — деактивиран въпрос не бива да държи точка,
        // иначе точките биха надвишили тавана и процентът би минал 100%.
        $points = $user->masteredQuizQuestions()
            ->where('quiz_questions.is_active', true)
            ->count();

        return ['points' => $points, 'available' => $available];
    }

    /**
     * Детерминистичният седмичен набор: едни и същи въпроси за всички през
     * дадена ISO седмица (софийско време), нови всеки понеделник. Това вижда
     * гостът и новодошлият; влезлият играч получава weeklyRoundFor().
     *
     * @return Collection<int, QuizQuestion>
     */
    public function weeklyQuestions(?Carbon $at = null): Collection
    {
        return $this->inWeeklyOrder(QuizQuestion::query()->active()->get(), $at ?? Carbon::now())
            ->take((int) config('quiz.count', 10))
            ->values();
    }

    /**
     * Седмичният кръг на конкретен играч: въпросите за отговаряне сега и
     * сметката на седмицата.
     *
     * Общият набор е еднакъв за всички, но при „един опит завинаги" въпрос,
     * отговорен в минала седмица, е мъртъв слот. При 40 въпроса в базата
     * редовните играчи получаваха набор, решен изцяло в минали седмици, а
     * страницата отчиташе старите им точки като седмични — „7 от 10" без нито
     * един отговор. Затова играчът тегли от СВОИТЕ неотговорени въпроси в
     * същия ред md5(id|седмица): за новодошлия това е точно общият набор, за
     * редовния — следващите по ред. Отговореното през текущата седмица държи
     * слота си до понеделник, така че таванът остава quiz.count на седмица.
     *
     * @return array{questions: Collection<int, QuizQuestion>, total: int, answered: int, points: int, unanswered: int}
     */
    public function weeklyRoundFor(?User $user, ?Carbon $at = null): array
    {
        $at = ($at ?? Carbon::now())->copy()->setTimezone('Europe/Sofia');

        /** @var array<int, int> $answeredIds id => позиция, за isset() */
        $answeredIds = [];
        $answeredThisWeek = collect();

        if ($user !== null) {
            $answeredIds = array_flip($user->answeredQuizQuestions()
                ->pluck('quiz_questions.id')
                ->map(fn (mixed $id): int => (int) $id)
                ->all());

            // Седмицата започва в понеделник 00:00 софийско време, а базата е
            // в UTC: границите влизат в заявката като UTC моменти, иначе
            // неделя 23:30 и понеделник 00:30 биха попаднали в една седмица.
            $weekStart = $at->copy()->startOfWeek(Carbon::MONDAY);

            $answeredThisWeek = $user->answeredQuizQuestions()
                ->where('quiz_questions.is_active', true)
                ->wherePivot('answered_at', '>=', $weekStart->copy()->utc())
                ->wherePivot('answered_at', '<', $weekStart->copy()->addWeek()->utc())
                ->get(['quiz_questions.id']);
        }

        $unanswered = $this->inWeeklyOrder(
            QuizQuestion::query()->active()->get()->reject(fn (QuizQuestion $q) => isset($answeredIds[$q->id])),
            $at,
        );

        $questions = $unanswered
            ->take(max(0, (int) config('quiz.count', 10) - $answeredThisWeek->count()))
            ->values();

        return [
            'questions' => $questions,
            'total' => $answeredThisWeek->count() + $questions->count(),
            'answered' => $answeredThisWeek->count(),
            'points' => $answeredThisWeek->filter(fn (QuizQuestion $q) => $q->pivot->first_correct_at !== null)->count(),
            'unanswered' => $unanswered->count(),
        ];
    }

    /**
     * Подредбата на седмицата: md5(id|ISO седмица в софийско време) —
     * детерминистична, без състояние и без крон.
     *
     * @param  Collection<int, QuizQuestion>  $questions
     * @return Collection<int, QuizQuestion>
     */
    private function inWeeklyOrder(Collection $questions, Carbon $at): Collection
    {
        $weekKey = $at->copy()->setTimezone('Europe/Sofia')->isoFormat('GGGG-[W]WW');

        return $questions
            ->sortBy(fn (QuizQuestion $q) => md5($q->id.'|'.$weekKey))
            ->values();
    }

    /**
     * Топ играчи по брой покорени въпроси. Без точки — извън класацията.
     *
     * @return Collection<int, array{position:int, id:int, name:string, points:int}>
     */
    public function leaderboard(int $limit = 10): Collection
    {
        return User::query()
            ->select('users.id', 'users.name')
            ->whereNull('users.banned_at')
            ->withCount(['masteredQuizQuestions as points' => fn ($query) => $query->where('quiz_questions.is_active', true)])
            // whereHas, а не having: withCount произвежда select подзаявка, а не
            // агрегат с GROUP BY — HAVING върху нея е невалиден SQL.
            ->whereHas('masteredQuizQuestions', fn ($query) => $query->where('quiz_questions.is_active', true))
            ->orderByDesc('points')
            ->orderBy('users.name')
            ->limit($limit)
            ->get()
            ->values()
            ->map(fn (User $user, int $index) => [
                'position' => $index + 1,
                'id' => $user->id,
                'name' => $user->publicName(),
                'points' => (int) $user->points,
            ]);
    }

    /**
     * Колко неотговорени активни въпроса остават на най-напредналия скорошен
     * играч — по него се мери дали понеделник ще има какво ново да му даде.
     * Скорошен = отговарял в последните $days дни: който е спрял да играе, не
     * диктува темпото. null, ако в прозореца никой не е играл.
     */
    public function fewestUnansweredAmongRecentPlayers(int $days = 28): ?int
    {
        $since = Carbon::now()->subDays($days);

        $players = User::query()
            ->whereNull('banned_at')
            ->whereHas('answeredQuizQuestions', fn ($query) => $query->where('quiz_question_user.answered_at', '>=', $since))
            ->withCount(['answeredQuizQuestions as answered_active' => fn ($query) => $query->where('quiz_questions.is_active', true)])
            ->get();

        if ($players->isEmpty()) {
            return null;
        }

        return max(0, QuizQuestion::query()->active()->count() - (int) $players->max('answered_active'));
    }

    /**
     * Брой активни въпроси, които потребителят още не е покорил — двигателят
     * на подсещането в седмичния дайджест.
     */
    public function unmasteredCountFor(User $user): int
    {
        return QuizQuestion::query()
            ->active()
            ->whereNotIn('id', $user->masteredQuizQuestions()->select('quiz_questions.id'))
            ->count();
    }
}
