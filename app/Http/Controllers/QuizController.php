<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Http\Requests\StoreQuizRequest;
use App\Models\QuizQuestion;
use App\Services\Quiz\QuizProgressService;
use App\Services\Quiz\QuizScoringService;
use Illuminate\Http\RedirectResponse;
use Illuminate\Support\Carbon;
use Inertia\Inertia;
use Inertia\Response;

class QuizController extends Controller
{
    public function index(QuizProgressService $progress): Response
    {
        $user = request()->user();

        // Въпросите на СЕДМИЦАТА — до quiz.count нови всеки понеделник. Един
        // опит на въпрос завинаги, затова влезлият играч тегли само от
        // въпросите, на които още не е отговарял, а седмичната сметка брои
        // само отговорите от тази седмица — виж weeklyRoundFor().
        $now = Carbon::now('Europe/Sofia');
        $round = $progress->weeklyRoundFor($user, $now);

        $questions = $round['questions']
            ->map(fn (QuizQuestion $q) => [
                'id' => $q->id,
                'question' => $q->question,
                'options' => $q->optionsList(),   // БЕЗ correct_option
            ])
            ->values();

        return Inertia::render('Quiz/Index', [
            'questions' => $questions,
            'result' => null,
            'stats' => $progress->statsFor($user),
            'leaderboard' => $progress->leaderboard(),
            'week' => (int) $now->isoWeek(),
            'weeklyTotal' => $round['total'],
            'weeklyAnswered' => $round['answered'],
            'weeklyPoints' => $round['points'],
            // Неотговорени въпроси изобщо (вкл. показаните): 0 значи, че
            // следващият понеделник няма да донесе нищо ново на този играч.
            'unansweredLeft' => $round['unanswered'],
        ]);
    }

    public function score(
        StoreQuizRequest $request,
        QuizScoringService $scoring,
        QuizProgressService $progress,
    ): Response|RedirectResponse {
        /** @var array<int, array{id: int, choice: int|null}> $answers */
        $answers = $request->validated()['answers'];

        $result = $scoring->score($answers);

        if ($result['review'] === []) {
            // Всички изпратени id-та са непознати/деактивирани — резултат 0/0 е безсмислен.
            return to_route('quiz');
        }

        // Историята и точките се пазят само за влезли потребители; гостите
        // играят точно както преди — нищо не се персистира.
        $user = $request->user();
        $recorded = $user !== null
            ? $progress->record($user, $result['review'])
            : ['points' => 0, 'previously_answered' => []];

        $result['new_points'] = $recorded['points'];

        // Вече отговорен въпрос (стар таб, гост, влязъл по средата) се
        // оценява, но не носи точка — прегледът трябва да го казва, иначе
        // верният отговор изглежда „изгубен".
        $result['review'] = array_map(fn (array $row): array => [
            ...$row,
            'previously_answered' => in_array($row['id'], $recorded['previously_answered'], true),
        ], $result['review']);

        // Рендер върху POST е умишлен trade-off: нищо не се персистира за гост,
        // затова няма смислен GET, към който да redirect-нем; резултатът живее
        // само в този POST отговор.
        return Inertia::render('Quiz/Index', [
            'questions' => [],
            'result' => $result,
            'stats' => $progress->statsFor($user),
            'leaderboard' => $progress->leaderboard(),
        ]);
    }
}
