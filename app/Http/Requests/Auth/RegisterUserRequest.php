<?php

declare(strict_types=1);

namespace App\Http\Requests\Auth;

use App\Models\User;
use App\Support\AttributionLabel;
use Closure;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rules\Password;
use Illuminate\Validation\Validator;

/**
 * The register form. Besides the Breeze fields it carries the 16+
 * attestation the terms require (a required tick, not a date of birth — we do
 * not want the birthday) and the hidden `source` label of the link that
 * brought the person here. A malformed label is dropped, never a reason to
 * refuse a registration.
 */
class RegisterUserRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    protected function prepareForValidation(): void
    {
        if ($this->has('source')) {
            $this->merge(['source' => AttributionLabel::normalize($this->input('source'))]);
        }
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'name' => ['required', 'string', 'max:255'],
            'email' => ['required', 'string', 'lowercase', 'email', 'max:255', 'unique:'.User::class],
            'password' => ['required', 'confirmed', Password::defaults()],
            'age_confirmed' => ['accepted'],
            'source' => ['nullable', 'string', 'max:32', 'regex:'.AttributionLabel::PATTERN],
        ];
    }

    /**
     * A form without the age tick at all is the page as it was before the
     * release, still open in somebody's browser. It has no place for that
     * error and would only empty the passwords, so the e-mail field says it.
     *
     * @return list<Closure(Validator): void>
     */
    public function after(): array
    {
        return [
            function (Validator $validator): void {
                if (! $this->has('age_confirmed')) {
                    $validator->errors()->add('email', 'Обновихме тази страница. Презареди я и опитай пак.');
                }
            },
        ];
    }

    /**
     * Bulgarian messages for the mistakes people actually make on this form;
     * the rest fall back to the framework's defaults.
     *
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            'name.required' => 'Напиши име или псевдоним.',
            'name.max' => 'Името е твърде дълго.',
            'email.required' => 'Напиши имейл адрес.',
            'email.email' => 'Това не прилича на имейл адрес.',
            'email.lowercase' => 'Напиши имейла с малки букви.',
            'email.unique' => 'Вече има акаунт с този имейл — влез в него.',
            'password.required' => 'Измисли парола.',
            'password.confirmed' => 'Двете пароли не съвпадат.',
            'age_confirmed.accepted' => 'Регистрацията е за хора с навършени 16 години.',
        ];
    }
}
