<?php

declare(strict_types=1);

namespace App\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;

class StoreQuizRequest extends FormRequest
{
    /** All elements of the answers, at every depth: 50 answers of an id and a choice are 150. */
    private const MAX_ELEMENTS = 200;

    public function authorize(): bool
    {
        return true; // публично, без акаунт
    }

    /**
     * More than any round holds is refused before the rules: the validator
     * unfolds answers.* over every element before it looks at max:50, so 40 KB
     * of zeros from anybody would hold a PHP process for seconds.
     */
    protected function prepareForValidation(): void
    {
        $answers = $this->input('answers');

        abort_if(is_array($answers) && count($answers, COUNT_RECURSIVE) > self::MAX_ELEMENTS, 422);
    }

    /** @return array<string, mixed> */
    public function rules(): array
    {
        return [
            'answers' => ['required', 'array', 'min:1', 'max:50'],
            'answers.*.id' => ['required', 'integer', 'distinct'],
            'answers.*.choice' => ['nullable', 'integer', 'between:1,4'],
        ];
    }
}
