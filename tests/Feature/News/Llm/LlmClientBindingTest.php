<?php

declare(strict_types=1);

use App\Services\News\Llm\AnthropicClient;
use App\Services\News\Llm\LlmClient;
use App\Services\News\Llm\MistralClient;
use App\Services\Quiz\QuizQuestionGenerator;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;

it('резолвва Anthropic драйвера по подразбиране', function () {
    config()->set('news.llm_driver', 'anthropic');

    expect(app(LlmClient::class))->toBeInstanceOf(AnthropicClient::class);
});

it('резолвва Mistral драйвера при news.llm_driver=mistral', function () {
    config()->set('news.llm_driver', 'mistral');

    expect(app(LlmClient::class))->toBeInstanceOf(MistralClient::class);
});

it('хвърля при непознат драйвер', function () {
    config()->set('news.llm_driver', 'openai');

    expect(fn () => app(LlmClient::class))->toThrow(InvalidArgumentException::class);
});

/** Клиентът, с който контейнерът е построил генератора на куиза. */
function quizGeneratorLlmClient(): LlmClient
{
    return (function (): LlmClient {
        return $this->llm;
    })->call(app(QuizQuestionGenerator::class));
}

it('генераторът на куиза ползва доставчика на новините при празно quiz.llm_driver', function () {
    config()->set('news.llm_driver', 'mistral');
    config()->set('quiz.llm_driver', '');

    expect(quizGeneratorLlmClient())->toBeInstanceOf(MistralClient::class);
});

it('генераторът на куиза минава на Claude с модела и effort-а от quiz, а новините остават', function () {
    config()->set('news.llm_driver', 'mistral');
    config()->set('quiz.llm_driver', 'anthropic');
    config()->set('quiz.llm_model', 'claude-haiku-5-5');
    config()->set('quiz.llm_effort', 'high');
    config()->set('quiz.llm_timeout', 300);
    config()->set('services.anthropic.timeout', 120);
    config()->set('services.anthropic.key', 'sk-ant-test');
    config()->set('services.anthropic.base_url', 'https://api.anthropic.com/v1');
    // Моделът на новините — не бива да изтече в заявките на куиза.
    config()->set('services.anthropic.model', 'claude-sonnet-4-6');

    Http::fake(['https://api.anthropic.com/*' => Http::response([
        'content' => [['type' => 'tool_use', 'id' => 'toolu_1', 'name' => 'answer_quiz_question', 'input' => ['chosen_option' => 1]]],
        'usage' => ['input_tokens' => 1, 'output_tokens' => 1],
    ], 200)]);

    $client = quizGeneratorLlmClient();
    $client->completeWithTool('s', 'u', 'answer_quiz_question', ['type' => 'object']);

    expect($client)->toBeInstanceOf(AnthropicClient::class)
        ->and(app(LlmClient::class))->toBeInstanceOf(MistralClient::class)
        // Черновата с размисъл не бива да виси на 120-секундния таймаут на новините.
        ->and((function (): ?int {
            return $this->timeout;
        })->call($client))->toBe(300);

    Http::assertSent(fn (Request $request) => $request['model'] === 'claude-haiku-5-5'
        && $request['tool_choice'] === ['type' => 'auto']
        && $request['output_config'] === ['effort' => 'high']);
});

it('подменен в тест LlmClient стига до генератора, когато куизът е на доставчика на новините', function () {
    config()->set('quiz.llm_driver', '');
    $fake = $this->mock(LlmClient::class);

    expect(quizGeneratorLlmClient())->toBe($fake);
});
