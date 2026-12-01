<?php

declare(strict_types=1);

use App\Models\QuizQuestion;
use App\Models\User;
use Illuminate\Support\Carbon;
use Inertia\Testing\AssertableInertia as Assert;

beforeEach(function () {
    config(['features.quiz' => true, 'quiz.count' => 10]);
});

afterEach(function () {
    Carbon::setTestNow();
});

/** @return array<int, int> id-тата от отговора на /quiz */
function quizIds($testCase): array
{
    $response = $testCase->get('/quiz')->assertOk();

    return collect($response->viewData('page')['props']['questions'])->pluck('id')->all();
}

/**
 * Влезлият играч предава целия си седмичен кръг: първите $correct вярно,
 * останалите грешно.
 *
 * @return array<int, int> id-тата, на които е отговорил
 */
function answerQuizRound($testCase, User $user, int $correct = PHP_INT_MAX): array
{
    $ids = collect($testCase->actingAs($user)->get('/quiz')->assertOk()->viewData('page')['props']['questions'])
        ->pluck('id')
        ->all();

    $answers = collect($ids)
        ->values()
        ->map(function (int $id, int $index) use ($correct): array {
            $correctOption = QuizQuestion::query()->findOrFail($id)->correct_option;

            return ['id' => $id, 'choice' => $index < $correct ? $correctOption : ($correctOption % 4) + 1];
        })
        ->all();

    $testCase->actingAs($user)->post('/quiz', ['answers' => $answers])->assertOk();

    return $ids;
}

it('дава един и същ набор през цялата седмица', function () {
    QuizQuestion::factory()->count(25)->create();
    Carbon::setTestNow(Carbon::parse('2026-09-01 10:00', 'Europe/Sofia'));

    $monday = quizIds($this);

    Carbon::setTestNow(Carbon::parse('2026-09-06 22:00', 'Europe/Sofia')); // неделя същата седмица
    $sunday = quizIds($this);

    expect($sunday)->toBe($monday)->and($monday)->toHaveCount(10);
});

it('сменя набора в понеделник', function () {
    QuizQuestion::factory()->count(25)->create();

    Carbon::setTestNow(Carbon::parse('2026-09-06 22:00', 'Europe/Sofia')); // неделя, седмица 36
    $thisWeek = quizIds($this);

    Carbon::setTestNow(Carbon::parse('2026-09-07 08:00', 'Europe/Sofia')); // понеделник, седмица 37
    $nextWeek = quizIds($this);

    // Подредбата е по md5(id|седмица) — вероятността два различни седмични
    // ключа да дадат същите 10 в същия ред е практически нулева.
    expect($nextWeek)->not->toBe($thisWeek);
});

it('подава номера на седмицата към страницата', function () {
    QuizQuestion::factory()->count(3)->create();
    Carbon::setTestNow(Carbon::parse('2026-09-01 10:00', 'Europe/Sofia'));

    $this->get('/quiz')
        ->assertInertia(fn (Assert $page) => $page->where('week', 36));
});

it('скрива покорените въпроси от седмичния набор', function () {
    QuizQuestion::factory()->count(25)->create();
    Carbon::setTestNow(Carbon::parse('2026-09-01 10:00', 'Europe/Sofia'));

    $user = User::factory()->create();
    $weeklyIds = quizIds($this);

    // Покорява първите 3 от седмичния набор с верните отговори.
    $answers = collect($weeklyIds)->take(3)
        ->map(fn (int $id) => ['id' => $id, 'choice' => QuizQuestion::query()->find($id)->correct_option])
        ->values()->all();
    $this->actingAs($user)->post('/quiz', ['answers' => $answers])->assertOk();

    $response = $this->actingAs($user)->get('/quiz')->assertOk();
    $props = $response->viewData('page')['props'];
    $shown = collect($props['questions'])->pluck('id')->all();

    expect($shown)->toHaveCount(7)
        ->and(array_intersect($shown, array_slice($weeklyIds, 0, 3)))->toBeEmpty()
        ->and($props['weeklyAnswered'])->toBe(3)
        ->and($props['weeklyTotal'])->toBe(10);
});

it('решил всичко за седмицата получава празен списък и пълен брояч', function () {
    QuizQuestion::factory()->count(12)->create();
    Carbon::setTestNow(Carbon::parse('2026-09-01 10:00', 'Europe/Sofia'));

    $user = User::factory()->create();
    $weeklyIds = quizIds($this);

    $answers = collect($weeklyIds)
        ->map(fn (int $id) => ['id' => $id, 'choice' => QuizQuestion::query()->find($id)->correct_option])
        ->values()->all();
    $this->actingAs($user)->post('/quiz', ['answers' => $answers])->assertOk();

    $props = $this->actingAs($user)->get('/quiz')->assertOk()->viewData('page')['props'];

    expect($props['questions'])->toBeEmpty()
        ->and($props['weeklyAnswered'])->toBe($props['weeklyTotal']);
});

it('гостът вижда пълния набор', function () {
    QuizQuestion::factory()->count(25)->create();
    Carbon::setTestNow(Carbon::parse('2026-09-01 10:00', 'Europe/Sofia'));

    expect(quizIds($this))->toHaveCount(10);
});

it('грешно отговорен въпрос също изчезва', function () {
    QuizQuestion::factory()->count(12)->create();
    Carbon::setTestNow(Carbon::parse('2026-09-01 10:00', 'Europe/Sofia'));

    $user = User::factory()->create();
    $weeklyIds = quizIds($this);
    $first = QuizQuestion::query()->find($weeklyIds[0]);

    // Грешен отговор: верният + 1 в кръг 1..4.
    $wrong = ($first->correct_option % 4) + 1;
    $this->actingAs($user)
        ->post('/quiz', ['answers' => [['id' => $first->id, 'choice' => $wrong]]])
        ->assertOk();

    $props = $this->actingAs($user)->get('/quiz')->assertOk()->viewData('page')['props'];

    expect(collect($props['questions'])->pluck('id')->all())->not->toContain($first->id)
        ->and($props['weeklyAnswered'])->toBe(1)
        ->and($props['weeklyPoints'])->toBe(0);
});

it('поправка в същата седмица не носи точка — прегледът разкри отговора', function () {
    QuizQuestion::factory()->count(12)->create();
    Carbon::setTestNow(Carbon::parse('2026-09-01 10:00', 'Europe/Sofia'));

    $user = User::factory()->create();
    $first = QuizQuestion::query()->find(quizIds($this)[0]);
    $wrong = ($first->correct_option % 4) + 1;

    $this->actingAs($user)->post('/quiz', ['answers' => [['id' => $first->id, 'choice' => $wrong]]]);
    $this->actingAs($user)->post('/quiz', ['answers' => [['id' => $first->id, 'choice' => $first->correct_option]]]);

    expect($user->fresh()->masteredQuizQuestions()->count())->toBe(0);
});

it('отговорен въпрос е изразходван завинаги — и следващата седмица', function () {
    QuizQuestion::factory()->count(5)->create(); // наборът е едни и същи 5 всяка седмица
    config(['quiz.count' => 5]);

    Carbon::setTestNow(Carbon::parse('2026-08-25 10:00', 'Europe/Sofia')); // седмица 35
    $user = User::factory()->create();
    $first = QuizQuestion::query()->find(quizIds($this)[0]);
    $wrong = ($first->correct_option % 4) + 1;
    $this->actingAs($user)->post('/quiz', ['answers' => [['id' => $first->id, 'choice' => $wrong]]]);

    Carbon::setTestNow(Carbon::parse('2026-09-01 10:00', 'Europe/Sofia')); // седмица 36

    // Въпросът НЕ се показва повече…
    $props = $this->actingAs($user)->get('/quiz')->assertOk()->viewData('page')['props'];
    expect(collect($props['questions'])->pluck('id')->all())->not->toContain($first->id);

    // …и дори верен отговор през API-то не носи точка.
    $this->actingAs($user)->post('/quiz', ['answers' => [['id' => $first->id, 'choice' => $first->correct_option]]]);
    expect($user->fresh()->masteredQuizQuestions()->count())->toBe(0);
});

it('отговореното в минали седмици не заема места, нито се брои за новата седмица', function () {
    // Сигналът от 01.12.2026: при малък басейн общият набор беше решен още в
    // минали седмици — страницата показваше „7 от 10" без нито един отговор,
    // а неотговорените въпроси оставаха скрити.
    QuizQuestion::factory()->count(12)->create();
    $user = User::factory()->create();

    Carbon::setTestNow(Carbon::parse('2026-11-17 10:00', 'Europe/Sofia')); // седмица 47
    $answered = answerQuizRound($this, $user, correct: 7);

    Carbon::setTestNow(Carbon::parse('2026-12-01 10:00', 'Europe/Sofia')); // седмица 49
    $props = $this->actingAs($user)->get('/quiz')->assertOk()->viewData('page')['props'];
    $shown = collect($props['questions'])->pluck('id')->all();

    expect($answered)->toHaveCount(10)
        ->and($shown)->toHaveCount(2)
        ->and(array_intersect($shown, $answered))->toBeEmpty()
        ->and($props['weeklyTotal'])->toBe(2)
        ->and($props['weeklyAnswered'])->toBe(0)
        ->and($props['weeklyPoints'])->toBe(0)
        ->and($props['unansweredLeft'])->toBe(2);
});

it('отговорилият на всичко вижда истината, а не стари точки като седмични', function () {
    QuizQuestion::factory()->count(10)->create();
    $user = User::factory()->create();

    Carbon::setTestNow(Carbon::parse('2026-11-17 10:00', 'Europe/Sofia'));
    answerQuizRound($this, $user, correct: 7);

    Carbon::setTestNow(Carbon::parse('2026-12-01 10:00', 'Europe/Sofia'));

    $this->actingAs($user)->get('/quiz')->assertInertia(fn (Assert $page) => $page
        ->has('questions', 0)
        ->where('weeklyTotal', 0)
        ->where('weeklyAnswered', 0)
        ->where('weeklyPoints', 0)
        ->where('unansweredLeft', 0)
        ->where('stats.points', 7)
        ->where('stats.available', 10)
    );
});

it('отговореното тази седмица държи слота си, а останалото чака понеделник', function () {
    QuizQuestion::factory()->count(12)->create();
    $user = User::factory()->create();

    Carbon::setTestNow(Carbon::parse('2026-12-01 10:00', 'Europe/Sofia')); // вторник, седмица 49
    answerQuizRound($this, $user, correct: 4);

    // Същата седмица: кръгът е изчерпан, а не допълнен от останалите два.
    $this->actingAs($user)->get('/quiz')->assertInertia(fn (Assert $page) => $page
        ->has('questions', 0)
        ->where('weeklyTotal', 10)
        ->where('weeklyAnswered', 10)
        ->where('weeklyPoints', 4)
        ->where('unansweredLeft', 2)
    );

    Carbon::setTestNow(Carbon::parse('2026-12-07 08:00', 'Europe/Sofia')); // понеделник, седмица 50

    $this->actingAs($user)->get('/quiz')->assertInertia(fn (Assert $page) => $page
        ->has('questions', 2)
        ->where('weeklyTotal', 2)
        ->where('weeklyAnswered', 0)
        ->where('weeklyPoints', 0)
    );
});

it('седмицата на играча се сменя в полунощ софийско време, не по UTC', function () {
    QuizQuestion::factory()->count(12)->create();
    $user = User::factory()->create();

    // Неделя 23:30 в София (21:30 UTC) — седмица 48.
    Carbon::setTestNow(Carbon::parse('2026-11-29 23:30', 'Europe/Sofia'));
    answerQuizRound($this, $user, correct: 10);

    // Понеделник 00:30 в София е още неделя (22:30) по UTC — но вече седмица 49.
    Carbon::setTestNow(Carbon::parse('2026-11-30 00:30', 'Europe/Sofia'));

    $this->actingAs($user)->get('/quiz')->assertInertia(fn (Assert $page) => $page
        ->has('questions', 2)
        ->where('weeklyAnswered', 0)
        ->where('weeklyPoints', 0)
    );
});

it('новодошлият получава общия набор на седмицата, както гостът', function () {
    QuizQuestion::factory()->count(25)->create();
    Carbon::setTestNow(Carbon::parse('2026-12-01 10:00', 'Europe/Sofia'));

    $guestIds = quizIds($this);

    // Чуждите отговори не местят набора на новодошлия.
    answerQuizRound($this, User::factory()->create(), correct: 5);

    $newcomer = User::factory()->create();
    $newcomerIds = collect($this->actingAs($newcomer)->get('/quiz')->assertOk()->viewData('page')['props']['questions'])
        ->pluck('id')
        ->all();

    expect($newcomerIds)->toBe($guestIds)->and($guestIds)->toHaveCount(10);
});

it('деактивиран въпрос не държи място и точка в седмичната сметка', function () {
    QuizQuestion::factory()->count(12)->create();
    $user = User::factory()->create();

    Carbon::setTestNow(Carbon::parse('2026-12-01 10:00', 'Europe/Sofia'));
    $answered = answerQuizRound($this, $user, correct: 10);

    QuizQuestion::query()->whereKey($answered[0])->update(['is_active' => false]);

    // Мястото му се освобождава за един от двата неотговорени въпроса.
    $this->actingAs($user)->get('/quiz')->assertInertia(fn (Assert $page) => $page
        ->has('questions', 1)
        ->where('weeklyTotal', 10)
        ->where('weeklyAnswered', 9)
        ->where('weeklyPoints', 9)
    );
});
