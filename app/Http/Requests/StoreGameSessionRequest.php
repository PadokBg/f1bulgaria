<?php

declare(strict_types=1);

namespace App\Http\Requests;

use App\Models\GameFailure;
use App\Models\GameSession;
use App\Support\InAppBrowser;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class StoreGameSessionRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null && ! $this->user()->isBanned();
    }

    /**
     * `context.in_app` is the server's, read from this request's user agent
     * (the same detector as the guest visits): a value the page sent is
     * overwritten, never trusted. A context that is not an array is left
     * alone so its rule still rejects it.
     */
    protected function prepareForValidation(): void
    {
        $context = $this->input('context');

        if ($context !== null && ! is_array($context)) {
            return;
        }

        $this->merge([
            'context' => [...($context ?? []), 'in_app' => InAppBrowser::detect($this->userAgent())],
        ]);
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'client_id' => ['sometimes', 'required', 'uuid'],
            'track' => ['required', 'string', Rule::in(array_keys((array) config('game.tracks', [])))],
            'device' => ['required', 'string', Rule::in([GameSession::DEVICE_MOBILE, GameSession::DEVICE_DESKTOP])],
            'mode' => ['required', 'string', Rule::in([GameSession::MODE_SOLO, GameSession::MODE_RACE])],
            'context' => ['sometimes', 'array:viewport_width,viewport_height,pixel_ratio,controls,graphics,transmission,sim_version,browser,os,render_tier,max_textures,gpu_family,visuals_v2,in_app'],
            'context.viewport_width' => ['sometimes', 'integer', 'between:1,16384'],
            'context.viewport_height' => ['sometimes', 'integer', 'between:1,16384'],
            // The shape first: decimal takes „000…1.5" of any length.
            'context.pixel_ratio' => ['bail', 'sometimes', 'regex:/^\d{1,2}(\.\d{1,4})?$/D', 'decimal:0,4', 'between:0.1,10'],
            'context.controls' => ['sometimes', Rule::in(['buttons', 'tilt', 'keyboard'])],
            'context.graphics' => ['sometimes', Rule::in(['auto', 'low', 'medium', 'high', 'ultra'])],
            'context.transmission' => ['sometimes', Rule::in(['auto', 'manual'])],
            'context.sim_version' => ['sometimes', 'integer', 'between:1,10000'],
            'context.browser' => ['sometimes', Rule::in(array_keys(GameSession::BROWSER_LABELS))],
            'context.os' => ['sometimes', Rule::in(array_keys(GameSession::OS_LABELS))],
            // Read from the renderer and the WebGL probe, which may not know them.
            // Null means unknown (dropped on store): a 422 on start loses the whole run.
            'context.render_tier' => ['sometimes', 'nullable', Rule::in(array_keys(GameSession::RENDER_TIER_LABELS))],
            'context.max_textures' => ['sometimes', 'nullable', 'integer', 'between:0,256'],
            'context.gpu_family' => ['sometimes', 'nullable', Rule::in(GameFailure::GPU_FAMILIES)],
            // FEATURE_GAME_VISUALS_V2 as the Game ran it (the flag, or an admin):
            // splits the rollout's sessions from the rest in the telemetry.
            'context.visuals_v2' => ['sometimes', 'boolean'],
            // Set in prepareForValidation from the user agent, never by the page.
            'context.in_app' => ['sometimes', Rule::in(InAppBrowser::values())],
        ];
    }
}
