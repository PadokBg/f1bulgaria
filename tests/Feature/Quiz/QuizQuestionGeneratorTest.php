<?php

declare(strict_types=1);

use App\Models\QuizQuestion;
use App\Models\User;
use App\Services\News\Llm\LlmClient;
use App\Services\Quiz\QuizQuestionGenerator;

beforeEach(function () {
    // Подмененият LlmClient стига до генератора само когато куизът е на
    // доставчика на новините — независимо какво пише в локалния .env.
    config(['quiz.llm_driver' => '']);
});

function draftResponse(array $questions): array
{
    return ['input' => ['questions' => $questions], 'input_tokens' => 10, 'output_tokens' => 20];
}

function verifierResponse(int $chosen, string $confidence = 'high', bool $ambiguous = false): array
{
    return [
        'input' => ['chosen_option' => $chosen, 'confidence' => $confidence, 'ambiguous' => $ambiguous],
        'input_tokens' => 5,
        'output_tokens' => 5,
    ];
}

function candidate(array $overrides = []): array
{
    return array_merge([
        'question' => 'През коя година Айртон Сена печели първата си титла?',
        'options' => ['1985', '1988', '1990', '1991'],
        'correct_option' => 2,
        'source_note' => 'Официалната статистика на ФИА за сезон 1988.',
    ], $overrides);
}

it('записва активен въпрос при единодушни проверители', function () {
    $llm = $this->mock(LlmClient::class);
    $llm->shouldReceive('completeWithTool')->once()
        ->withArgs(fn (...$args) => $args[2] === 'draft_quiz_questions')
        ->andReturn(draftResponse([candidate()]));
    $llm->shouldReceive('completeWithTool')->twice()
        ->withArgs(fn (...$args) => $args[2] === 'answer_quiz_question')
        ->andReturn(verifierResponse(2));

    $stats = app(QuizQuestionGenerator::class)->generate(1);

    $saved = QuizQuestion::query()->first();

    expect($stats['saved'])->toBe(1)
        ->and($saved->is_active)->toBeTrue()
        ->and($saved->correct_option)->toBe(2)
        ->and($saved->source_note)->toContain('ФИА');
});

it('дава на генератора правилата за изписване на имената и „Гран при“', function () {
    // На 01.12.2026 излязоха „Бръмбъм (Brabham)“, „Тиръл (Tyrrell)“ и
    // „Гран При“ — правилото „утвърдена транскрипция“ само по себе си не стигна.
    $systemPrompt = null;

    $llm = $this->mock(LlmClient::class);
    $llm->shouldReceive('completeWithTool')->once()
        ->withArgs(function (...$args) use (&$systemPrompt) {
            $systemPrompt = $args[0];

            return $args[2] === 'draft_quiz_questions';
        })
        ->andReturn(draftResponse([]));

    app(QuizQuestionGenerator::class)->generate(1);

    expect($systemPrompt)
        ->toContain('Брабам, Тирел')
        ->toContain('Без латиница в скоби')
        ->toContain('„Гран при на Монако“, никога „Гран При“');
});

it('отхвърля, когато проверител посочи друг отговор', function () {
    $llm = $this->mock(LlmClient::class);
    $llm->shouldReceive('completeWithTool')->once()
        ->withArgs(fn (...$args) => $args[2] === 'draft_quiz_questions')
        ->andReturn(draftResponse([candidate()]));
    // Първият проверител „познава" грешно обявения отговор → отказ веднага.
    $llm->shouldReceive('completeWithTool')->once()
        ->withArgs(fn (...$args) => $args[2] === 'answer_quiz_question')
        ->andReturn(verifierResponse(3));

    $stats = app(QuizQuestionGenerator::class)->generate(1);

    expect($stats['rejected'])->toBe(1)
        ->and(QuizQuestion::query()->count())->toBe(0);
});

it('отхвърля при ниска увереност или двусмислие', function () {
    $llm = $this->mock(LlmClient::class);
    $llm->shouldReceive('completeWithTool')
        ->withArgs(fn (...$args) => $args[2] === 'draft_quiz_questions')
        ->andReturn(draftResponse([
            candidate(),
            candidate(['question' => 'Колко завоя има пистата в Монако?']),
        ]));
    $llm->shouldReceive('completeWithTool')
        ->withArgs(fn (...$args) => $args[2] === 'answer_quiz_question')
        ->andReturn(
            verifierResponse(2, confidence: 'low'),   // №1: колебание
            verifierResponse(2, ambiguous: true),     // №2: двусмислие
        );

    $stats = app(QuizQuestionGenerator::class)->generate(2);

    expect($stats['rejected'])->toBe(2)
        ->and(QuizQuestion::query()->count())->toBe(0);
});

it('пропуска дубликат на съществуващ въпрос без да вика проверителите', function () {
    QuizQuestion::factory()->create(['question' => 'През коя година Айртон Сена печели първата си титла?']);

    $llm = $this->mock(LlmClient::class);
    $llm->shouldReceive('completeWithTool')->once()
        ->withArgs(fn (...$args) => $args[2] === 'draft_quiz_questions')
        ->andReturn(draftResponse([candidate()]));
    $llm->shouldNotReceive('completeWithTool')
        ->withArgs(fn (...$args) => $args[2] === 'answer_quiz_question');

    $stats = app(QuizQuestionGenerator::class)->generate(1);

    expect($stats['duplicates'])->toBe(1)
        ->and(QuizQuestion::query()->count())->toBe(1);
});

it('отхвърля невалидна структура без проверители', function () {
    $llm = $this->mock(LlmClient::class);
    $llm->shouldReceive('completeWithTool')->once()
        ->withArgs(fn (...$args) => $args[2] === 'draft_quiz_questions')
        ->andReturn(draftResponse([
            candidate(['options' => ['1985', '1988', '1988', '1991']]), // повторена опция
            candidate(['question' => 'Друг въпрос?', 'correct_option' => 7]),
        ]));
    $llm->shouldNotReceive('completeWithTool')
        ->withArgs(fn (...$args) => $args[2] === 'answer_quiz_question');

    $stats = app(QuizQuestionGenerator::class)->generate(2);

    expect($stats['rejected'])->toBe(2)
        ->and(QuizQuestion::query()->count())->toBe(0);
});

it('top-up мълчи при пълен басейн', function () {
    config(['quiz.pool_target' => 5]);
    QuizQuestion::factory()->count(6)->create();

    $llm = $this->mock(LlmClient::class);
    $llm->shouldNotReceive('completeWithTool');

    $this->artisan('padok:generate-quiz-questions', ['--top-up' => true])->assertSuccessful();
});

it('top-up генерира при изтънял басейн', function () {
    config(['quiz.pool_target' => 5, 'quiz.generate_batch' => 1]);
    QuizQuestion::factory()->count(2)->create();

    $llm = $this->mock(LlmClient::class);
    $llm->shouldReceive('completeWithTool')->once()
        ->withArgs(fn (...$args) => $args[2] === 'draft_quiz_questions')
        ->andReturn(draftResponse([candidate()]));
    $llm->shouldReceive('completeWithTool')->twice()
        ->withArgs(fn (...$args) => $args[2] === 'answer_quiz_question')
        ->andReturn(verifierResponse(2));

    $this->artisan('padok:generate-quiz-questions', ['--top-up' => true])->assertSuccessful();

    expect(QuizQuestion::query()->count())->toBe(3);
});

it('дописва на кръгове, докато стигне искания брой записани', function () {
    config(['quiz.generate_batch' => 10, 'quiz.generate_max_rounds' => 3]);

    $draftPrompts = [];

    $llm = $this->mock(LlmClient::class);
    $llm->shouldReceive('completeWithTool')
        ->withArgs(function (...$args) use (&$draftPrompts) {
            if ($args[2] !== 'draft_quiz_questions') {
                return false;
            }

            $draftPrompts[] = $args[1];

            return true;
        })
        ->andReturn(
            draftResponse([
                candidate(),
                candidate([
                    'question' => 'Колко завоя има пистата в Монако?',
                    'options' => ['12', '15', '19', '23'],
                    'correct_option' => 3,
                ]),
            ]),
            draftResponse([
                candidate([
                    'question' => 'Кой е първият световен шампион във Формула 1?',
                    'options' => ['Джузепе Фарина', 'Хуан Мануел Фанджо', 'Алберто Аскари', 'Майк Хоторн'],
                    'correct_option' => 1,
                ]),
            ]),
        );

    $llm->shouldReceive('completeWithTool')
        ->withArgs(fn (...$args) => $args[2] === 'answer_quiz_question')
        ->andReturn(
            verifierResponse(2), verifierResponse(2),   // първи кандидат: минава
            verifierResponse(1),                        // втори: проверителят сочи друго → отказ
            verifierResponse(1), verifierResponse(1),   // трети (втори кръг): минава
        );

    $this->artisan('padok:generate-quiz-questions', ['--count' => 2])->assertSuccessful();

    expect(QuizQuestion::query()->count())->toBe(2)
        ->and($draftPrompts)->toHaveCount(2)
        // Отпадналият въпрос не е в базата — вторият кръг трябва да го получи
        // изрично, иначе моделът го предлага пак и се плаща за същия отказ.
        ->and($draftPrompts[1])->toContain('Колко завоя има пистата в Монако?');
});

it('спира веднага, ако кръгът върне нула чернови', function () {
    config(['quiz.generate_max_rounds' => 4]);

    $llm = $this->mock(LlmClient::class);
    $llm->shouldReceive('completeWithTool')->once()
        ->withArgs(fn (...$args) => $args[2] === 'draft_quiz_questions')
        ->andReturn(draftResponse([]));

    $this->artisan('padok:generate-quiz-questions', ['--count' => 3])->assertSuccessful();

    expect(QuizQuestion::query()->count())->toBe(0);
});

it('top-up дописва и при пълен басейн, ако най-напредналият играч няма пълен кръг', function () {
    // Сигналът от 01.12.2026: 40 активни = „пълен басейн", а редовните играчи
    // бяха отговорили на всичко и генераторът мълчеше от 16.09.
    config(['quiz.pool_target' => 5, 'quiz.count' => 3, 'quiz.generate_batch' => 10, 'quiz.generate_max_rounds' => 1]);
    $active = QuizQuestion::factory()->count(6)->create();
    $retired = QuizQuestion::factory()->inactive()->create();

    $veteran = User::factory()->create();
    // 5 от 6-те активни + деактивираният: остава му 1 активен, а
    // деактивираният не бива да го сваля на 0.
    $veteran->answeredQuizQuestions()->attach(
        [...$active->take(5)->pluck('id')->all(), $retired->id],
        ['answered_at' => now()->subDays(3)],
    );

    $llm = $this->mock(LlmClient::class);
    $llm->shouldReceive('completeWithTool')->once()
        ->withArgs(fn (...$args) => $args[2] === 'draft_quiz_questions'
            // липсват 2 до кръг от 3 → 4 чернови с резерв
            && str_contains($args[1], 'Напиши 4 нови въпроса'))
        ->andReturn(draftResponse([candidate()]));
    $llm->shouldReceive('completeWithTool')->twice()
        ->withArgs(fn (...$args) => $args[2] === 'answer_quiz_question')
        ->andReturn(verifierResponse(2));

    $this->artisan('padok:generate-quiz-questions', ['--top-up' => true])->assertSuccessful();

    expect(QuizQuestion::query()->active()->count())->toBe(7);
});

it('top-up не се води по играч, спрял да играе, нито по баннат', function () {
    config(['quiz.pool_target' => 5, 'quiz.count' => 3]);
    $questions = QuizQuestion::factory()->count(6)->create();

    $gone = User::factory()->create();
    $gone->answeredQuizQuestions()->attach($questions->pluck('id')->all(), ['answered_at' => now()->subDays(60)]);

    $banned = User::factory()->create(['banned_at' => now()]);
    $banned->answeredQuizQuestions()->attach($questions->pluck('id')->all(), ['answered_at' => now()->subDay()]);

    $llm = $this->mock(LlmClient::class);
    $llm->shouldNotReceive('completeWithTool');

    $this->artisan('padok:generate-quiz-questions', ['--top-up' => true])->assertSuccessful();
});

it('top-up иска само липсващото до целта, не цял пакет', function () {
    config(['quiz.pool_target' => 12, 'quiz.generate_batch' => 10, 'quiz.generate_max_rounds' => 1]);
    QuizQuestion::factory()->count(11)->create();

    $llm = $this->mock(LlmClient::class);
    $llm->shouldReceive('completeWithTool')->once()
        ->withArgs(fn (...$args) => $args[2] === 'draft_quiz_questions'
            // липсва 1 → искаме 2 чернови с резерв, не 10
            && str_contains($args[1], 'Напиши 2 нови въпроса'))
        ->andReturn(draftResponse([candidate()]));
    $llm->shouldReceive('completeWithTool')->twice()
        ->withArgs(fn (...$args) => $args[2] === 'answer_quiz_question')
        ->andReturn(verifierResponse(2));

    $this->artisan('padok:generate-quiz-questions', ['--top-up' => true])->assertSuccessful();

    expect(QuizQuestion::query()->count())->toBe(12);
});
