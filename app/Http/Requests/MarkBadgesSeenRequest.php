<?php

declare(strict_types=1);

namespace App\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;

/**
 * Closing the badge notice. `slugs` names the badges it showed, so that one
 * won while the page was open is announced on the next page. A page from
 * before the list sends none and marks everything, as it always did.
 */
class MarkBadgesSeenRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null;
    }

    /**
     * No `slugs.*`: the validator would unfold it over every element before it
     * looks at max:50. slugs() leaves out what is not text.
     *
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'slugs' => ['nullable', 'array', 'max:50'],
        ];
    }

    /** @return list<string>|null null when the page named no badges at all */
    public function slugs(): ?array
    {
        $slugs = $this->validated('slugs');

        return is_array($slugs) ? array_values(array_filter($slugs, is_string(...))) : null;
    }
}
